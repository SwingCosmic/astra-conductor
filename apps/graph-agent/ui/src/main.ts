import { createApp } from "vue";
import {
  credentialServiceKey,
  initTheme,
  whenThemeReady,
  providerServiceKey,
  providerUiOptionsKey,
  startupUpgradeServiceKey,
} from "@astra-conductor/shared-ui";
import "@astra-conductor/shared-ui/styles";
import App from "./App.vue";
import {
  createGraphAgentService,
  graphServiceKey,
} from "./services/graph-agent-service.js";

initTheme({ product: "graph-agent" });
const service = createGraphAgentService();
const app = createApp(App);
app.provide(graphServiceKey, service);
app.provide(providerServiceKey, service.providers);
app.provide(credentialServiceKey, service.credentials);
app.provide(startupUpgradeServiceKey, service.startupUpgrade);
app.provide(providerUiOptionsKey, { sessionPrefix: "graphagent" });
void whenThemeReady().then(() => app.mount("#app"));
window.addEventListener(
  "beforeunload",
  () => {
    app.unmount();
    service.dispose();
  },
  { once: true },
);
