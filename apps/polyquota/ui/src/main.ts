import { createServices } from "./services/create-services";
import { hostServiceKey } from "./services/host-service-vue";
import { createApp } from "vue";
import { hydrateTheme, initTheme, whenThemeReady } from "@astra-conductor/shared-ui";
import App from "./App.vue";
import { polyQuotaServiceKey } from "./services/polyquota-service-vue";
import "@astra-conductor/shared-ui/styles";
import "./styles/index.scss";

initTheme({ product: "polyquota" });
const { service, host } = createServices(
  import.meta.env.VITE_POLYQUOTA_MODE,
  import.meta.env.VITE_POLYQUOTA_API_BASE,
);
if (host) {
  void hydrateTheme(service.appearance);
}
const app = createApp(App).provide(polyQuotaServiceKey, service);
if (host) app.provide(hostServiceKey, host);
void whenThemeReady().then(() => app.mount("#app"));
