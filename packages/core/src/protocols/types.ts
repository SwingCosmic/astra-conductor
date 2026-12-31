import type { TranslatorDefinition } from "./translation/translator.js";
import type {
  EndpointProtocol,
  JsonValue,
  ModelCatalogSourceKind,
  ModelEndpointDescriptor,
  ModelFacts,
  ModelRoute,
  ProtocolFamily,
  ProviderOperation,
} from "@astra-conductor/contract/common";
import type {
  DiscoveredModel,
  ProtocolRequestDraft,
  RequestPlan,
} from "../providers/model-policy.js";

/** The three inputs an endpoint reads from a native request. Client headers never reach it. */
export interface NativeRequestParts {
  /** Path parameters as decoded by the host router. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: Pick<URLSearchParams, "get" | "size">;
  readonly body: Readonly<Record<string, unknown>>;
}

/** A protocol target relative to the authorized route root. */
export interface NativeTarget {
  readonly relativePath: string;
  /** Query items the protocol action needs. */
  readonly query: Readonly<Record<string, string>>;
}

export interface EncodeInput {
  readonly route: ModelRoute;
  readonly facts: Partial<ModelFacts>;
  /** Text of the single user turn. */
  readonly prompt: string;
  readonly systemPrompt?: string;
}

/** Result of one bounded read of a native chat request. */
export interface ParsedNativeChat {
  readonly protocol: EndpointProtocol;
  readonly model: string;
  readonly stream: boolean;
  readonly body: Readonly<Record<string, unknown>>;
  readonly bytes: ArrayBuffer;
  /** Value declared through the entry family's version header, null when absent. */
  readonly version: string | null;
}

/** The constraint by which a policy asks the protocol itself to turn thinking off. */
export interface NativeDisable {
  /** Dot path of the standard field. */
  readonly field: string;
  readonly value: JsonValue;
}

export interface ChatProtocol {
  readonly protocol: EndpointProtocol;
  encode(plan: RequestPlan, input: EncodeInput): ProtocolRequestDraft;
  parse(input: NativeRequestParts): { model: string; stream: boolean };
  restore(body: ParsedNativeChat["body"], plan: RequestPlan): ParsedNativeChat["body"];
  validate(body: ParsedNativeChat["body"], plan: RequestPlan): void;
  target(upstreamModelId: string, stream: boolean): NativeTarget;
  /** Absent when the endpoint has no standard field for turning thinking off. */
  readonly nativeDisable?: NativeDisable;
}

/** Capabilities registered together for one chat endpoint. */
export interface ChatEndpointModule {
  readonly protocol: ChatProtocol;
  readonly translator?: TranslatorDefinition;
}

/** Error detail already reduced to safe values. */
export type SafeErrorDetail = {
  readonly type: string;
  readonly message: string;
};

export interface NativeFamily {
  readonly family: ProtocolFamily;
  readonly versionHeader?: string;
  versionHeaders(route: ModelRoute): Record<string, string>;
  readErrorType(value: unknown): string | undefined;
  formatError(detail: SafeErrorDetail): JsonValue;
}

/** A chat endpoint together with its descriptor and family rules. */
export interface NativeChatEntry {
  readonly protocol: EndpointProtocol;
  readonly endpoint: ChatProtocol;
  readonly descriptor: ModelEndpointDescriptor;
  readonly family: NativeFamily;
}

export type CatalogProtocolId = string;

export interface CatalogPage<TData = undefined> {
  /** Raw entries for the current page; vendor policies may replace or filter them. */
  readonly entries: readonly unknown[] | null;
  readonly hasMore: boolean;
  /** Continuation cursor when more pages follow. */
  readonly cursor?: string;
  /** Page-level metadata needed when parsing individual entries. */
  readonly data: TData;
}

/** Read metadata handed to entry parsing by the catalog reader or pagination loop. */
export interface CatalogReadContext {
  readonly root: string | null;
  readonly revision: string;
  readonly observedAt: string;
}

export type CatalogModelReadContext<TData = undefined> = TData extends undefined
  ? CatalogReadContext
  : CatalogReadContext & TData;

export interface CatalogProtocolMeta {
  readonly auth: "anonymous" | "account-key";
  readonly scope: "protocol-family" | "provider-site";
  readonly authoritativeMembership: boolean;
  readonly source: ModelCatalogSourceKind;
  readonly family?: ProtocolFamily;
}
export interface CatalogProtocol<TRow = unknown, TData = unknown>
  extends CatalogProtocolMeta {
  readonly protocol: CatalogProtocolId;
  readonly maxBytes: number;
  readonly defaultTimeoutMs?: number;
  readonly root?: string;
  /** Anonymous site catalogs may require a form POST instead of a GET. */
  page(cursor: string | null): NativeTarget & { readonly form?: URLSearchParams };
  parsePage(raw: unknown, cursor?: string | null): CatalogPage<TData>;
  /** Only catalogs with overlapping partitions may combine repeated model IDs. */
  mergeDuplicate?(previous: TRow, next: TRow): TRow;
  toModel?(row: TRow): DiscoveredModel;
  parseModel(entry: unknown, read: CatalogModelReadContext<TData>): TRow;
}

export type FamilyCatalogProtocol = CatalogProtocol<DiscoveredModel, undefined>;

interface OperationProtocol {
  readonly protocol: EndpointProtocol;
  target(upstreamModelId: string): NativeTarget;
  validate(body: Readonly<Record<string, unknown>>, plan: RequestPlan): void;
}
export interface JsonSyncProtocol extends OperationProtocol {
  readonly feature: "json-sync";
}
export interface MediaProtocol extends OperationProtocol {
  readonly feature: "media";
  readonly encodings: readonly ("json" | "multipart")[];
  readonly responseTypes: readonly string[];
}
export type TaskStatus = "pending" | "complete" | "failed";
export interface AsyncTaskProtocol extends OperationProtocol {
  readonly feature: "async-task";
  taskId(response: unknown): string;
  statusTarget(id: string): NativeTarget;
  status(response: unknown): TaskStatus;
  resultTarget(id: string, status: unknown): NativeTarget;
}
export type OperationImplementation =
  | JsonSyncProtocol
  | MediaProtocol
  | AsyncTaskProtocol;
export interface ProtocolFeatureMap {
  readonly "json-sync": {
    readonly key: EndpointProtocol;
    readonly entry: JsonSyncProtocol;
  };
  readonly media: { readonly key: EndpointProtocol; readonly entry: MediaProtocol };
  readonly "async-task": {
    readonly key: EndpointProtocol;
    readonly entry: AsyncTaskProtocol;
  };
  readonly chat: { readonly key: EndpointProtocol; readonly entry: NativeChatEntry };
  readonly catalog: { readonly key: CatalogProtocolId; readonly entry: CatalogProtocol };
}

export type ProtocolFeatureKind = keyof ProtocolFeatureMap;

export interface EndpointFilter {
  readonly feature?: Exclude<ProtocolFeatureKind, "catalog">;
  readonly operation?: ProviderOperation;
  readonly family?: ProtocolFamily;
}
