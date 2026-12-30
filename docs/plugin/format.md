# 插件的格式

## 文件结构

插件必须包含以下文件:

- `manifest.json`: 插件的清单文件，包含插件的名称、版本、作者等信息。

- 任意js/ts/jsx/tsx文件: 
  - 入口文件: 即manifest.json中`main`字段指定的文件, 该文件必须导出一个对象, 对象中必须包含`enable(ctx)`方法, 可选包含`disable(ctx)`, `error(err, ctx)`方法
  - 其他文件: 插件可以包含任意文件/目录, 这些文件可以被入口文件或其他文件导入使用

可选包含以下文件: (缺失不会使插件加载失败，但部分可能影响功能)

- `config.schema.json`: 插件的配置表单定义，当然并不一定要这个文件名，只要清单中指向这个文件即可

- `README.md`: 插件说明文件，用于向用户介绍插件的功能及如何使用该插件

- `icon.png`: 插件在 webui 中显示的图标，支持常用图片格式(包括svg和gif)和`favicon`别名

- `assets/`目录: 插件资源目录，会被 `ctx.assets` 对象挂载一个只读 FS

## 清单文件

清单文件必须是有效的json5格式, 并且必须包含以下字段:

| 字段 | 类型 | 必填 | 说明 |
| ---|---|---|---|
| `id` | string | 是 | 插件的唯一标识符, 通常由小写字母, 数字, 连字符组成, 例如`my-plugin` |
| `main` | string | 是 | 插件的入口文件, 相对于插件根目录的路径, 例如`index.js` |
| `version` | string | 是 | 插件的版本号, 遵循语义化版本规范, 例如`1.0.0` |
| `type` | string | 否 | 插件的类型, 可选值为`adapter`、`normal`或`service`, 默认为`normal`。`service` 类型的插件必须放在根目录 `services/` 下(见[服务插件](service.md)) |
| `name` | string | 否 | 插件的名称, 用于展示给用户, 例如`My Plugin` |
| `author` | string | 否 | 插件的作者, 用于展示给用户, 例如`Baka Cirno` |
| `description` | string | 否 | 插件的描述, 用于展示给用户, 例如`This is my plugin` |
| `dependencies` | object | 否 | 插件的依赖关系, 键为依赖插件的id, 值为依赖插件的版本号, 例如`{"other-plugin": ">1.0.0"}` |
| `config` | string | 否 | 配置生成文件, 相对于插件根目录, 例如`config.json`。该文件同时提供控件定义与默认值;` |

## 入口文件

入口文件必须默认导出一个对象, 称为**插件模块**

插件模块必须包含`enable(ctx)`方法, 该方法在插件被启用时调用, 用于初始化插件

插件模块也支持可选的以下方法:

- `disable(ctx)`: 当插件被停用(禁用/卸载)时调用, 用于清理插件资源

- `error(err, ctx)`: 当 `enable` 或 `disable` 抛出异常时调用, 用于清理插件在半途遗留的模块级副作用(不是运行期任意错误的兜底钩子)。`ctx` 为本次生命周期使用的上下文, 调用时框架尚未执行 `dispose()`, 返回后上下文即被释放, 因此不要在其中再注册新的回调或指令

上面三个方法均可以为异步函数

入口文件可以导入其目录下的其他文件, 也可以导入npm包

原生模块(`.node` 二进制)不参与打包: 构建时会把它标记为外部依赖, 由宿主按绝对路径加载。因此插件可以自带或依赖原生模块, 但二进制必须与运行平台的架构/ABI 匹配。

## 配置生成文件

该文件为JSON文件, 用于WebUI前端生成表单控件及后端值校验

该JSON的控件定义见 `src/config/types.ts`, 结构与语义见 [Config生成文件](../schemas/config.md)。

## 模板

**manifest.json**
```json
{
	"id": "example",
	"version": "0.0.0",
	"name": "Example Plugin",
	"author": "Someone",
	"main": "index.js",
	"description": "这是简介",
	"config": "config.json",
	"dependencies": {
		"other": "any"
	}
}
```

**入口文件 (`index.js`)**
```javascript
export default {
	enable(ctx) {
		// 初始化插件
	},
	disable(ctx) {
		// 清理插件资源
	},
	error(err, ctx) {
		// 处理 enable/disable 抛出的错误(此时 ctx 尚未 dispose)
	}
};
```

**配置生成文件 (config.schema.json)**
```json
{
	"controls": [
		{
			"type": "input",
			"id": "name",
			"label": "名称",
			"default": "chirucat"
		}
	]
}
```