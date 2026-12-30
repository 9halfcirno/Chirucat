# Chirucat插件

**Chirucat插件**, 即为框架提供具体功能的模块, 也可以让框架接入不同的聊天平台, 或为框架提供基础服务

## 概述

插件是Chirucat的核心部分, 既可以通过插件来扩展框架的功能, 也可以通过插件来接入不同的聊天平台。插件由三部分组成：

- **`manifest.json`**：插件清单，声明插件 ID、版本、入口文件等
- **入口模块**：默认导出一个 `{ enable(ctx), disable?(ctx), error?(err, ctx) }`
- **配置Schema**: 该部分是可选的插件配置定义文件, 用于为插件添加配置选项

> 以及不用声明的 `README.md` 和 `icon.png` 文件，等下你可以在 **插件格式** 文档看到

## 插件的三种类型

插件分为三类:

- **适配器插件**：用于接入不同的聊天平台, 例如QQ, 微信, Discord等
- **功能插件**: 用于为Bot添加不同的功能, 如响应命令/消息等
- **服务插件**: 框架级基础设施插件, 放在根目录`services/`下, 全局单例、由核心管理生命周期, 见[服务插件](service.md)

---

## 插件开发

Chirucat插件系统使用 **esbuild** 对插件代码进行打包, 因此插件开发语言可使用任意 esbuild 支持的语言, 例如 TypeScript, JavaScript, JSX, TSX 等

具体加载行为请见 [**插件加载器**](loader.md) (建议优先阅读)

### 文档

- [插件开发准则](guidelines.md)
- [插件格式](format.md)
- [插件加载器](loader.md)
- [适配器插件开发](adapter.md)
- [服务插件](service.md)
- [插件上下文](./contexts/index.md)