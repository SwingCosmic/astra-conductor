import { createApp } from "vue";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/motion.css";
import App from "./App.vue";
import { vReveal } from "./composables/useReveal";

const app = createApp(App);
app.directive("reveal", vReveal);
app.mount("#app");
