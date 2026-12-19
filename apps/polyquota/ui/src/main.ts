import { createServices } from "./services/create-services";
import { hostServiceKey } from "./services/host-service-vue";
import { createApp } from "vue";
import {
  initTheme,
  startupUpgradeServiceKey,
  whenThemeReady,
} from "@astra-conductor/shared-ui";
import App from "./App.vue";
import { polyQuotaServiceKey } from "./services/polyquota-service-vue";
import "@astra-conductor/shared-ui/styles";
import "./styles/index.scss";

initTheme({ product: "polyquota" });
const { service, host, startupUpgrade } = createServices(
  import.meta.env.VITE_POLYQUOTA_MODE,
  import.meta.env.VITE_POLYQUOTA_API_BASE,
);
const app = createApp(App).provide(polyQuotaServiceKey, service);
if (host) app.provide(hostServiceKey, host);
if (startupUpgrade) app.provide(startupUpgradeServiceKey, startupUpgrade);
void whenThemeReady().then(() => app.mount("#app"));
