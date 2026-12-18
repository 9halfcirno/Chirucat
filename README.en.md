<div align="center">
  <img src="./src/webui/public/favicon.png" alt="Cute little dumpling" width="200">
  <h1>Chirucat!</h1>
  <p>A cross-platform chatbot framework</p>

  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT"></a>

  [<a href="./README.md">简体中文</a>]
</div>

> The protocol and user experience are still being refined, and it is already usable for building IM chatbots. Issues and PRs are welcome ~

---

## ✨ What Can Chirucat Do?

- **Cross-platform**: Bots can run across platforms via adapters and link users across them.
- **Multi-bot**: Spin up multiple bots with different plugins for independent features ~
- **Plugins as features**: Each bot's capabilities come from plugins, and can even span different platforms!

Chirucat uses the Chiru protocol to align bot standards across platforms as closely as possible, so developers can write code once and run it everywhere!

Of course, making a bot run flawlessly on every platform is never easy, so doing our best is good enough ~

## 📦 Quick Start

### 1. Install Node.js

Download and install an LTS release from [nodejs.org](https://nodejs.org).

> Node 24.2+ is recommended. If you hit dependency version issues, try downgrading versions in `package.json`.
>
> Minimum supported versions are Node 22.18+ or 24.2+, as parts of the codebase use newer syntax and features.

### 2. Get Chirucat

Open a terminal and run the following commands (downloading and extracting a ZIP archive works too ~):

```bash
git clone https://github.com/9halfcirno/Chirucat
cd Chirucat
```

Once inside the project directory, run:

```bash
npm install
```

to install the framework dependencies.

### 3. Start Chirucat

From the project root, run:

```bash
npm run app
```

Wait a moment and the framework will open the WebUI locally at `http://localhost:7636`.

On first launch, default configuration files are generated and the WebUI password is printed in the terminal (you can check it later in `configs/webui.json`).

### 4. Create Your First Bot

Open the **bots** page in the WebUI and click the `+` button at the top to open the Bot creation dialog and create your Bot.

### Connecting to Chat Platforms

To bring a Bot onto a chat platform, install the corresponding "adapter" plugin (provided by the community). See each plugin's documentation for setup details.

The framework also ships with three built-in adapters ~

| Platform | Plugin | Description |
| --- | --- | --- |
| QQBot | `qq-adapter` | Official QQ bot; compliant, though with tighter restrictions |
| OneBot11 | `onebot11-adapter` | Unofficial QQ bot; powerful, though with account ban risks |
| Discord | `discord-adapter` | Discord bot with a capable Bot API |

## 📖 Concepts at a Glance

| Term | What It Is |
| --- | --- |
| Bot | A chatbot instance with its own name, config, and plugins |
| Plugin | A module that extends bot features; most capabilities come from plugins |
| Adapter | A "bridge" connecting bots to chat platforms (also a plugin) |
| Service | A plugin that extends the framework itself, such as event interception or permission management |

## 💻 For Developers

Want to build plugins or adapters for Chirucat? Read the [Plugin Development Guide](docs/plugin/index.md)!

## Roadmap

See [TODO](TODO.md).

## License

[MIT](LICENSE) © 2026 9halfcirno
