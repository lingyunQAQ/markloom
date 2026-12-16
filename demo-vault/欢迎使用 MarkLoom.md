---
title: 欢迎使用 MarkLoom
tags: [入门, MarkLoom, 开源]
---

# 欢迎使用 MarkLoom

**MarkLoom** 是一个**本地优先、三端互通、Agent 原生**的开源 Markdown 编辑器与展示器。你的所有笔记以纯正的 `.md` 文件保存在本地文件夹中，完全掌握在自己手上。

## 为什么选择 MarkLoom？

| 特性 | 传统云笔记 | 纯本地编辑器 | MarkLoom |
| :--- | :---: | :---: | :---: |
| 开源且数据归属本地 | 否 | 是 | **是** |
| 坚果云 / 阿里云盘多云同步 | 绑定自家云 | 需折腾插件 | **开箱即用（Manifest 增量）** |
| 手机 / 平板 / 电脑三端互通 | 是 | 较弱 | **自适应 PWA + 局域网/云同步** |
| Agent 修改安全审阅 | 无 | 直接覆盖风险 | **PR 式 Diff 审阅工作台** |

## 渲染能力展示

### 1. 架构工作流（Mermaid）

```mermaid
flowchart LR
    Local["本地 .md 仓库"] <-->|Manifest 三向增量同步| Cloud["坚果云 WebDAV / 阿里云盘"]
    Local <-->|MCP Server + Skills| Agent["Claude / Cursor / Antigravity"]
    Agent -->|生成 Change Proposal| Review["PR 式 Diff 审阅台"]
    Review -->|人工确认合并| Local
```

### 2. 数学公式（KaTeX）

单次同步的请求次数与文件总数 $N$ 无关，仅取决于变更文件数 $\Delta$：

$$
T_{\text{sync}} = 1_{\text{manifest}} + \Delta_{\text{upload}} + \Delta_{\text{download}}
$$

### 3. 代码高亮与双链

```typescript
// 通过双链连接到另一篇笔记
const guide = "[[架构与同步原理]]";
console.log(`正在阅读 ${guide}`);
```

> 推荐继续阅读：[[架构与同步原理]] 或 [[指南/接入 Agent 与 MCP]]。

## 快速体验任务清单

- [x] 启动本地服务并打开演示知识库
- [ ] 在左侧切换「编辑 / 分屏 / 纯净阅读」模式
- [ ] 打开「Agent 审批」面板，点击「模拟 Agent 提交提案」体验 Diff 审阅
- [ ] 打开「同步设置」，配置坚果云 WebDAV 或阿里云盘扫码登录
