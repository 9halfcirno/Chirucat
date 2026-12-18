<div align="center">
  <img src="./src/webui/public/favicon.png" alt="可爱小团子" width="200">
  <h1>Chirucat!</h1>
  <p>跨平台的聊天机器人框架</p>

  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT"></a>

  [<a href="./README.en.md">English</a>]
</div>

> 目前处在协议与使用体验的完善阶段，已可用于开发 IM 聊天机器人，欢迎提 Issues 或 PR ~


---

## ✨ Chirucat 能做什么？

- **跨平台**：Bot 可通过平台适配器在不同平台使用，以及关联用户
- **多 Bot**：创建多个 Bot 以搭载不同插件！实现互相独立的功能内容~
- **插件即功能**：机器人的各自功能均由插件决定，甚至出现在不同平台!

Chirucat 通过 Chiru 协议来尽可能对齐各平台 Bot 标准以实现跨平台，使开发者的代码只需要一次编写即可在各个平台使用！

当然让 Bot 完美的跑在各个平台总是不易的，不过尽力而为就好了嘛~

## 📦 快速开始

### 1. 安装 Node.js

到 [nodejs.org](https://nodejs.org) 下载并安装 LTS 版本。

> 推荐 Node 24.2+，如果遇到依赖包版本问题请尝试降级`package.json`中的依赖包版本
> 
> 最低使用版本为 Node 22.18+ 或 24.2+，因为部分代码使用到较新语法和特性

### 2. 获取 Chirucat

打开终端，使用以下命令 (当然下载 zip 文件再解压也一样哦~)

```bash
git clone https://github.com/9halfcirno/Chirucat
cd Chirucat
```

进入项目目录后执行：

```bash
npm install
```

来安装框架依赖

### 3. 启动 Chirucat

在项目根目录下运行

```bash
npm run app
```

等待一会儿，你就看到框架会在本地`http://localhost:7636`打开WebUI

如果是第一次启动，会生成默认配置，WebUI的密码会打印在终端，后续可在`configs/webui.json`中查看

### 4. 创建初始Bot

在WebUI中打开 **bots** 页面，点击上方"+"号即可弹出 Bot 创建对话框并创建你的 Bot

### 连接聊天平台

要让机器人上某个聊天平台，需要安装对应的「适配器」插件（由社区提供）。接入方法见对应插件的说明。

框架已经提供了内置的三个适配器~

| 平台 | 插件 | 描述 |
|---|---|---|
| QQBot | `qq-adapter` | QQ 官方的机器人，合规但是限制也大 |
| OneBot11 | `onebot11-adapter` | 非 QQ 官方机器人，能力强大但是有封号风险 |
| Discord | `discord-adapter` | Discord 机器人，拥有强大的 Bot API |

## 📖 概念速览

| 名词 | 是什么 |
| --- | --- |
| 机器人(Bot) | 一个聊天机器人实例，有自己的名字，配置和插件 |
| 插件 | 用于扩展机器人功能的模块，机器人多数功能均需要插件提供 |
| 适配器 | 连接机器人和聊天平台的「桥梁」，也是插件 |
| 服务 | 即扩展框架功能的插件，可实现事件拦截，权限管理等 |

## 💻 给开发者

想为 Chirucat 开发插件或适配器？请阅读[插件开发指南](docs/plugin/index.md)！

## 未来计划

详见[TODO](TODO.md)

## 许可证

[MIT](LICENSE) © 2026 9halfcirno
