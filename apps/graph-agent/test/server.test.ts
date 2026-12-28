import { describe, expect, it, vi } from "vitest";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrokerError } from "@astra-conductor/credentials";
import { startGraphServer } from "../src/platform/node/start-server.js";
import {
  acquireProfileLock,
  ProfileInUseError,
} from "@astra-conductor/core/host/profile-lock";
import { createGraphBrokerHost } from "../src/platform/broker-host.js";

import {
  cleanup,
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "./helpers/graph-server.js";

describe("GraphAgent common provider host", () => {
  it("restores an import as a writable private backend until an explicit, successful migration", async () => {
    const directory = await temporaryDirectory();
    const vault = await temporaryDirectory();
    const protection = cipher();
    const sharingDirectory = path.join(directory, "credential-sharing");
    await mkdir(sharingDirectory);
    const version = {
      vaultId: "vault",
      storageVersion: "version",
      attemptId: "attempt",
      keyId: "key",
    };
    const keyRef = "existing.key";
    await writeFile(
      path.join(sharingDirectory, keyRef),
      await protection.encrypt(
        JSON.stringify({
          version,
          masterKey: Buffer.alloc(32, 9).toString("base64url"),
        }),
      ),
    );
    const file = path.join(sharingDirectory, "migration-state.json");
    const binding = {
      vaultDirectory: vault,
      version,
      clientId: "existing-graph-client",
      sourceWatermark: "watermark",
      keyRef,
      recordCount: 1,
      accounts: [
        {
          id: "shared-preview",
          provider: "codex",
          maskedIdentifier: "test***",
          canRefresh: true,
          revision: "1",
        },
      ],
    };
    await writeFile(
      file,
      JSON.stringify({
        formatVersion: 1,
        product: "graph-agent",
        migrationState: "import-ready",
        selectedBackend: "private",
        binding,
      }),
    );
    const host = {
      localPackageDirectory: directory,
      inspect: async () => ({
        installState: "installed" as const,
        installedVersion: "0.3.0",
        installedApiLevel: "3",
        installationDirectory: directory,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      connect: vi.fn(async () => {
        throw new BrokerError("broker-disconnected");
      }),
    };
    const graph = await fixture(directory, protection, { host });
    const status = await (
      await graph.app.request("/api/v1/credential-sharing/status")
    ).json();
    expect(status.value).toMatchObject({
      role: "both",
      migrationState: "import-ready",
      selectedBackend: "private",
      activeBackend: "private",
      rememberedKey: true,
      accounts: [{ id: "shared-preview" }],
    });
    expect(host.connect).not.toHaveBeenCalled();
    const add = await graph.command("/api/v1/auth/sessions/start", {
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: fictionalSecret,
    });
    expect(add.status).toBe(200);
    const before = await graph.snapshot();
    expect(before.accounts).toHaveLength(1);
    expect(before.backend.active).toBe("private");
    const failed = await graph.command("/api/v1/credential-sharing/enable-shared");
    expect(failed.ok).toBe(false);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      migrationState: "import-ready",
      selectedBackend: "private",
      binding,
    });
    await graph.services.stop();
    const restored = await fixture(directory, protection, { host });
    const after = await restored.snapshot();
    expect(after.accounts).toEqual(before.accounts);
    expect(after.actions.startAuth.state).toBe("enabled");
    expect(after.backend).toMatchObject({ selected: "private", active: "private" });
  });

  it("disables private authorization before calling a provider when OS protection is unavailable", async () => {
    const protection = cipher();
    protection.isAvailable = async () => false;
    const graph = await fixture(await temporaryDirectory(), protection);
    expect(await graph.snapshot()).toMatchObject({
      backend: { selected: "private", active: "unavailable" },
      actions: { startAuth: { state: "disabled" } },
    });
    expect(
      (
        await graph.command("/api/v1/auth/sessions/start", {
          offeringId: "bigmodel-coding-plan",
          method: "api-key",
          apiKey: fictionalSecret,
        })
      ).status,
    ).toBe(503);
    expect(graph.upstream).not.toHaveBeenCalled();
    const status = await (
      await graph.app.request("/api/v1/credential-sharing/status")
    ).json();
    expect(status.value.privateAvailable).toBe(false);
    expect(status.value.capabilities.verifyImport.state).toBe("disabled");
  });
  it("does not mint a Web broker grant when its configured identity has no existing protected authorization", async () => {
    const directory = await temporaryDirectory();
    await writeFile(
      path.join(directory, "manifest.json"),
      JSON.stringify({ vaultId: "fictional-vault" }),
    );
    const host = createGraphBrokerHost(directory, true);
    const inspect = vi.spyOn(host, "inspect");
    await expect(
      host.connect(directory, "unapproved-client", "instance"),
    ).rejects.toMatchObject({
      code: "access-denied",
    });
    expect(inspect).not.toHaveBeenCalled();
  });
  it("writes only protected private credentials and restores account identity, enablement and deletion independently", async () => {
    const directory = await temporaryDirectory();
    const protection = cipher();
    const first = await fixture(directory, protection);
    const response = await first.command("/api/v1/auth/sessions/start", {
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: fictionalSecret,
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.ok).toBe(true);
    const accountId = result.value.account.id as string;
    expect(JSON.stringify(result)).not.toContain(fictionalSecret);
    await first.command(`/api/v1/accounts/${accountId}/set-enabled`, { enabled: false });
    expect((await first.snapshot()).accounts[0].enabled).toBe(false);
    const rawVault = await readFile(
      path.join(directory, "private-business.json"),
      "utf8",
    );
    expect(rawVault).not.toContain(fictionalSecret);
    const savedVault = JSON.parse(rawVault);
    expect(Object.keys(savedVault).sort()).toEqual(["credentials", "version"]);
    expect(savedVault.credentials[0]).toMatchObject({
      accountId,
      providerId: "zai",
      dataVersion: 2,
    });
    expect(savedVault.credentials[0]).not.toHaveProperty("offeringId");
    await first.services.stop();
    const restored = await fixture(directory, protection);
    expect((await restored.snapshot()).accounts[0]).toMatchObject({
      id: accountId,
      enabled: false,
    });
    const otherDirectory = await temporaryDirectory();
    const other = await fixture(otherDirectory, protection);
    await other.command("/api/v1/auth/sessions/start", {
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: fictionalSecret,
    });
    await restored.command(`/api/v1/accounts/${accountId}/delete`);
    expect((await restored.snapshot()).accounts).toHaveLength(0);
    expect((await other.snapshot()).accounts).toHaveLength(1);
    await restored.services.stop();
    const deleted = await fixture(directory, protection);
    expect((await deleted.snapshot()).accounts).toHaveLength(0);
  });

  it("keeps Web running without a private vault and rejects credential writes before any provider request", async () => {
    const directory = await temporaryDirectory();
    const web = await fixture(directory);
    expect(await web.snapshot()).toMatchObject({
      backend: { selected: "shared", active: "unavailable" },
      actions: { startAuth: { state: "disabled" } },
    });
    const response = await web.command("/api/v1/auth/sessions/start", {
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: fictionalSecret,
    });
    expect(response.status).toBe(503);
    expect(web.upstream).not.toHaveBeenCalled();
    const status = await (
      await web.app.request("/api/v1/credential-sharing/status")
    ).json();
    expect(status.value).toMatchObject({
      privateAvailable: false,
      activeBackend: "unavailable",
      role: "receiver",
    });
    expect(await readdir(directory)).not.toContain("private-business.json");
  });

  it("rejects stale mutation contexts and publishes a single mixed event stream", async () => {
    const fixtureData = await fixture(await temporaryDirectory(), cipher());
    const response = await fixtureData.app.request("/api/v1/auth/sessions/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instanceId: "old",
        contextId: "old",
        offeringId: "bigmodel-coding-plan",
        method: "api-key",
        apiKey: fictionalSecret,
      }),
    });
    expect(response.status).toBe(409);
    expect(fixtureData.upstream).not.toHaveBeenCalled();
    const events = await fixtureData.app.request("/api/v1/events");
    const reader = events.body!.getReader();
    const ready = new TextDecoder().decode((await reader.read()).value);
    expect(ready).toContain('"scope":"providers"');
    expect(ready).toContain('"scope":"credentials"');
    await fixtureData.command("/api/v1/auth/sessions/start", {
      offeringId: "bigmodel-coding-plan",
      method: "api-key",
      apiKey: fictionalSecret,
    });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "event: changed",
    );
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      '"scope":"credentials"',
    );
    await reader.cancel();
  });

  it("serves formal Web with a same-origin boundary and an exclusive business profile", async () => {
    const directory = await temporaryDirectory();
    await writeFile(path.join(directory, "graphagent.lock"), String(process.pid));
    const server = await startGraphServer({ port: 0, directory, env: {} });
    cleanup.push(() => server.stop());
    await server.ready;
    expect((await fetch(`${server.url}/api/v1/providers`)).status).toBe(200);
    expect(
      (
        await fetch(`${server.url}/api/v1/providers`, {
          headers: { Origin: "https://example.invalid" },
        })
      ).status,
    ).toBe(403);
    expect(() => acquireProfileLock(directory)).toThrow(ProfileInUseError);
    await server.stop();
    const release = acquireProfileLock(directory);
    release();
    expect(await readFile(path.join(directory, "graphagent.lock"), "utf8")).toBe(
      String(process.pid),
    );
  });

  it("reads using a restricted Web grant without requiring export, import or events permissions", async () => {
    const directory = await temporaryDirectory();
    const methods: string[] = [];
    let canRead = true;
    const opaque = {
      credentialId: "opaque",
      revision: "1",
      createdByClientId: "source",
      lastUpdatedByClientId: "source",
      contentType: "application/octet-stream",
      payloadFormatVersion: 1,
      metadata: { provider: "opaque", maskedIdentifier: fictionalSecret },
    };
    const web = await fixture(directory, undefined, {
      brokerBinding: { vaultDirectory: directory, clientId: "web-reader" },
      host: {
        localPackageDirectory: directory,
        inspect: async () => ({
          installState: "installed",
          installedVersion: "0.3.0",
          installationDirectory: directory,
        }),
        install: async () => undefined,
        uninstall: async () => undefined,
        connect: async () => ({
          close() {},
          call: async method => {
            methods.push(method);
            if (method === "status") return { ownership: "broker" };
            if (method === "listCredentials")
              return { items: [opaque], nextCursor: null };
            if (method === "getSnapshotWatermark" && canRead)
              return {
                vaultId: "vault",
                storageVersion: "version",
                watermark: "a".repeat(64),
              };
            if (method === "disconnect") return {};
            throw new BrokerError("forbidden");
          },
        }),
      },
    });
    await vi.waitFor(() => expect(methods).toContain("getSnapshotWatermark"));
    expect((await web.snapshot()).backend).toMatchObject({
      selected: "shared",
      active: "shared",
    });
    expect(methods).not.toContain("getSharingState");
    const status = await (
      await web.app.request("/api/v1/credential-sharing/status")
    ).json();
    expect(status.value).toMatchObject({
      privateAvailable: false,
      accounts: [],
      recordCount: 0,
    });
    expect(JSON.stringify(status)).not.toContain(fictionalSecret);
    canRead = false;
    expect(
      (await (await web.command("/api/v1/credential-sharing/retry")).json()).ok,
    ).toBe(false);
    expect((await web.snapshot()).backend.active).toBe("unavailable");
  });

  it("disables broker access during an event-stream outage and recovers without a private fallback", async () => {
    const directory = await temporaryDirectory();
    let offline = false;
    const web = await fixture(directory, undefined, {
      brokerBinding: { vaultDirectory: directory, clientId: "existing-graph-client" },
      host: {
        localPackageDirectory: directory,
        inspect: async () => ({
          installState: "installed",
          installedVersion: "1.0.0",
          installationDirectory: directory,
        }),
        install: async () => undefined,
        uninstall: async () => undefined,
        connect: async () => ({
          close() {},
          call: async method => {
            if (method === "status") return { ownership: "broker" };
            if (method === "listCredentials") return { items: [], nextCursor: null };
            if (method === "getSnapshotWatermark")
              return {
                vaultId: "vault",
                storageVersion: "version",
                watermark: "a".repeat(64),
              };
            if (method === "watchEvents") {
              await new Promise(resolve => setTimeout(resolve, 20));
              if (offline) throw new BrokerError("access-denied");
              return { items: [], nextCursor: "0" };
            }
            if (method === "disconnect") return {};
            throw new Error("unexpected broker method");
          },
        }),
      },
    });
    expect((await web.snapshot()).backend.active).toBe("shared");
    offline = true;
    await vi.waitFor(() => expect(web.services.runtime.isConnected).toBe(false));
    expect((await web.snapshot()).backend).toMatchObject({
      selected: "shared",
      active: "unavailable",
    });
    expect(web.upstream).not.toHaveBeenCalled();
    offline = false;
    await vi.waitFor(() => expect(web.services.runtime.isConnected).toBe(true), {
      timeout: 3000,
    });
    expect((await web.snapshot()).backend.active).toBe("shared");
    expect(await readdir(directory)).not.toContain("private-business.json");
  });
});
