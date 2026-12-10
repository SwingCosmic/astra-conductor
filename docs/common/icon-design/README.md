# PolyQuota / GraphAgent 图标设计

本目录保存两个产品共同使用的产品族纯矢量母版。母版自身只保留纯图形，不包含圆角矩形、半透明底色或阴影（这些均在应用内展示层按需叠加）。

- **PolyQuota**：采用深浅双端高对比亮钴蓝 `#2F7CF6`，以严格 120° 三等分节点表达汇聚。
- **GraphAgent**：采用深浅双端高对比亮电光紫 `#9366FF`，将四个圆点约束为正四面体四顶点的平面投影，并将弧形四角星置于投影质心。

## 资产

- `polyquota.svg`、`polyquota-white.svg`：PolyQuota 标准纯矢量与纯白版本。
- `polyquota-green.svg`、`polyquota-orange.svg`、`polyquota-red.svg`、`polyquota-unknown.svg`：PolyQuota 状态版本。
- `graphagent.svg`、`graphagent-white.svg`：GraphAgent 标准纯矢量与纯白版本。
- `graphagent-construction.svg`：GraphAgent 正四面体投影构造说明，保留六条棱、背向棱标记和中心到四顶点的四条辅助线。
- `product-family-review.svg`：产品族设计总览，可直接在浏览器中查看。

## 标准纯矢量几何（`viewBox="0 0 64 64"`）

为兼顾浅/深壁纸、资源管理器大图标及应用内展示的清晰度，标准母版放大了节点、四角星、连线粗细与画布占比：

- **PolyQuota 标准版**：严格 120° 三等分节点，圆环中心 `(32, 34.6)`、半径 `26.6`，圆环与连线宽度 `2.8`，外围三节点半径 `6.2`（画布占比 91.4% × 95.0%）。中央圆角卡片 `26.4×26.4`（圆角 `5.2`，边框 `1.6`），内含三条 `18.6×4.1` 进度条。
- **GraphAgent 标准版**：从标准正四面体出发，依次绕 X、Y、Z 轴旋转 12°、8°、35° 后正交投影，等比放大并居中于 `64×64` 画布（画布占比 92.4% × 94.4%）；四个顶点圆半径统一为 `6.2`，轮廓连线宽度 `3.0`，右下棱从中点断开表达未完成派发；质心 `(36, 33.6)` 处放置直径 `21.0` 的弧形四角星。
- **PolyQuota 状态版**：与应用内额度档位一致：剩余量高于 50% 为绿色（3 条 `#168C4B`），高于 20% 且不高于 50% 为橙色（2 条 `#D97908`），不高于 20% 为红色（1 条 `#DA304B`），未知为灰色（3 条 `#6E7C8A`），未亮起条为白色。

## 派生资产与多尺寸策略

- **静态应用图标（`.ico` 与 `256px` `.png`）**：
  - `.ico` 小尺寸帧（`16 / 20 / 24 / 32px`，任务栏与窗口标题栏）：基于纯矢量母版在底层叠加约 `0.25px @24` 的抗锯齿极细浅色外描边，浅深任务栏均清晰锐利。
  - `.ico` 大尺寸帧（`40 / 48 / 64 / 256px`）与 `256px` `.png`（资源管理器、桌面、开始菜单、安装器）：直接输出纯矢量原图，不加底色和阴影。
- **PolyQuota 系统托盘（4 档额度 · 无描边双极性 · 精简资产）**：
  - 仅针对运行态实际用到的 4 档额度（`green / orange / red / unknown`）生成托盘产物，不输出散落的多尺寸托盘 PNG。
  - **Windows 托盘**：每档额度按浅/深极性各封装 1 个多帧 `.ico`（`tray-{tone}.ico` / `tray-{tone}-dark.ico`），内嵌 **`16px` 与 `24px`** 小尺寸像素优化帧（`createSmallIconSvg`，无描边）以及 **`32px` 与 `256px`** 标准纯矢量帧；由 Win32 `LoadImage` 按系统 DPI 自动挑选最清晰帧。
  - **Linux 托盘**：直接使用全尺寸 `256px` 标准矢量 PNG（`polyquota-{tone}.png` / `polyquota-{tone}-dark.png`）。
  - 浅色托盘采用 `#2F7CF6` 框 + 浅色状态条；深色托盘采用 `#7CB0FF` 框 + `#141923`/`#263042` 内槽与未亮槽 + 高亮状态条 `#34D399` / `#FBBF24` / `#F87171` / `#94A3B8`。

## 重新生成

修改母版或像素布局脚本后运行：

```powershell
pnpm --filter @astra-conductor/polyquota icons:generate
pnpm --filter @astra-conductor/graph-agent icons:generate
```

PolyQuota 派生资源哈希清单保存在 `apps/polyquota/test/fixtures/icons-manifest.json`，由单测校验一致性。
