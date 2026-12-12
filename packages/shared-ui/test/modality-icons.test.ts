import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mount } from "@vue/test-utils";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import {
  MODALITY_META,
  MODALITY_ORDER,
  MODEL_TYPE_META,
  MODEL_TYPE_ORDER,
  ModalityIcons,
  ModelTypeIcon,
  getIcon,
  isIconName,
} from "../src/index";

const tokensPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/theme/tokens.css",
);

function parseHexRgb(hex: string): [number, number, number] {
  const normalized = hex.trim().replace(/^#/, "");
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("modality & model-type icons and semantic tokens", () => {
  it("registers all 8 modality icons and 5 model-type/unverified icons with valid SVG geometry", () => {
    const expectedIcons = [
      ...MODALITY_ORDER.map((key) => MODALITY_META[key].icon),
      "mic",
      "music",
      "image-search",
      "arrow-up-down",
      "question",
    ];

    for (const name of expectedIcons) {
      expect(isIconName(name), `missing icon ${name}`).toBe(true);
      const def = getIcon(name);
      expect(def, `missing definition for ${name}`).toBeDefined();
      for (const points of def?.polylines ?? []) {
        expect(points, `${name} polyline must only contain numeric coordinates`).toMatch(
          /^[\d.\s,-]+$/,
        );
      }
    }
  });

  it("declares WCAG 2.1 AA auxiliary color tokens for both light and dark schemes", () => {
    const css = readFileSync(tokensPath, "utf8");
    const bySelector: Record<string, Record<string, string>> = {};
    postcss.parse(css).walkRules((rule) => {
      for (const selector of rule.selectors) {
        bySelector[selector] ??= {};
        rule.walkDecls((decl) => {
          bySelector[selector]![decl.prop] = decl.value;
        });
      }
    });

    const schemes = [
      { selector: ':root[data-color-scheme="light"]', surface: "#ffffff" },
      { selector: ':root[data-color-scheme="dark"]', surface: "#252526" },
    ] as const;

    for (const { selector, surface } of schemes) {
      const tokens = { ...bySelector[":root"], ...bySelector[selector] };
      for (const color of [
        "blue",
        "green",
        "purple",
        "orange",
        "pink",
        "cyan",
        "indigo",
        "amber",
      ]) {
        const fg = tokens[`--aux-${color}-fg`];
        const bg = tokens[`--aux-${color}-bg`];
        const border = tokens[`--aux-${color}-border`];
        expect(fg, `${selector} --aux-${color}-fg`).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(bg, `${selector} --aux-${color}-bg`).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(border, `${selector} --aux-${color}-border`).toMatch(/^#[0-9a-fA-F]{6}$/);
        expect(contrastRatio(fg!, bg!), `${selector} ${color} fg vs bg`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          contrastRatio(fg!, surface),
          `${selector} ${color} fg vs surface`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("renders ModalityIcons primary, optional, editable, and unknown states cleanly", async () => {
    const wrapper = mount(ModalityIcons, {
      props: {
        inputs: ["text", "image", "audio"],
        outputs: ["image", "text"],
        primaryInput: "text",
        primaryOutput: "image",
        editable: true,
      },
    });

    expect(wrapper.attributes("aria-label")).toBe(
      "输入：文本（主输入）、图像（可选）、音频（可选）；输出：图像（主输出）、文本（可选）",
    );

    const badges = wrapper.findAll(".modality-badge");
    expect(badges).toHaveLength(5);
    expect(badges[0]?.classes()).toContain("is-primary");
    expect(badges[0]?.element.tagName).toBe("BUTTON");
    expect(badges[1]?.classes()).toContain("is-optional");
    expect(badges[1]?.attributes("title")).toBe("图像（可选）");
    expect(badges[3]?.classes()).toContain("is-primary");
    expect(badges[3]?.element.tagName).toBe("SPAN");

    await badges[1]!.trigger("click");
    expect(wrapper.emitted("toggle")).toEqual([["input", "image"]]);
    wrapper.unmount();

    const unknown = mount(ModalityIcons, { props: { unknown: true } });
    expect(unknown.find(".modality-badge.is-unknown svg.app-icon").exists()).toBe(true);
    expect(unknown.attributes("aria-label")).toBe("模态待核实");
    unknown.unmount();
  });

  it("keeps editable positions stable and uses selection order only for primary roles", async () => {
    const wrapper = mount(ModalityIcons, {
      props: { side: "input", inputs: ["text"], editable: true },
    });
    const positions = () => wrapper.findAll(".modality-badge").map((b) => b.element);
    const original = positions();
    await wrapper.setProps({ inputs: ["audio", "text"] });
    positions().forEach((el, i) => expect(el).toBe(original[i]));
    expect(original[2]!.getAttribute("aria-label")).toBe("输入：音频（主输入）");
    expect(original[0]!.getAttribute("aria-label")).toBe("输入：文本（可选）");
    await wrapper.setProps({ inputs: ["text"] });
    positions().forEach((el, i) => expect(el).toBe(original[i]));
    await wrapper.setProps({ side: "output", outputs: ["image", "text"] });
    const outputs = positions();
    expect(outputs[0]!.tagName).toBe("BUTTON");
    expect(outputs[1]!.tagName).toBe("SPAN");
    expect(outputs[1]!.getAttribute("aria-label")).toBe("输出：图像（主输出）");
    wrapper.unmount();
  });

  it("renders ModelTypeIcon for all 10 model types, multi-type models, and unverified state", () => {
    for (const type of MODEL_TYPE_ORDER) {
      const meta = MODEL_TYPE_META[type];
      const wrapper = mount(ModelTypeIcon, { props: { modelType: type } });
      const badge = wrapper.get(".model-type-badge");
      expect(badge.classes()).toContain(`is-${meta.tone}`);
      expect(badge.attributes("title")).toBe(meta.label);
      expect(badge.attributes("aria-label")).toBe(meta.label);
      expect(badge.find("svg.app-icon").exists()).toBe(true);
      wrapper.unmount();
    }

    const multi = mount(ModelTypeIcon, {
      props: { modelTypes: ["text-llm", "image-recognition"] },
    });
    expect(multi.findAll(".model-type-badge")).toHaveLength(2);
    multi.unmount();

    const unknown = mount(ModelTypeIcon, { props: { unknown: true } });
    const unknownBadge = unknown.get(".model-type-badge");
    expect(unknownBadge.classes()).toContain("is-unknown");
    expect(unknownBadge.attributes("aria-label")).toBe("待核实");
    unknown.unmount();
  });
});
