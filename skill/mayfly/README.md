# Mayfly Skill

这是给 Agent 用的 Skill 包。人看的安装与使用说明在仓库根目录：

- [简体中文](../../README.md) ｜ [繁體中文](../../README.zh-TW.md) ｜ [English](../../README.en.md) ｜ [日本語](../../README.ja.md)

## 这个 Skill 让 Agent 学会什么

在需要访问受控资源时，不去翻环境变量、不去读 `.env`，而是：

1. `mayfly status` 看有没有活着的句柄
2. 没有就 `mayfly request`，把批准链接交给用户
3. 用户按一次指纹
4. `mayfly call` 完成访问
5. 用完 `mayfly revoke`

它同时知道三条禁令：不把批准链接当普通 URL 去 fetch、不去 `~/.mayfly/` 里找凭据、不把长期密钥写进任何文件。

## 装到 Agent

**Claude Code**

```bash
cp -r skill/mayfly ~/.claude/skills/
```

**Claude Projects 或其他云电脑**

把整个仓库 clone 到那台机器，再把 `skill/mayfly` 复制到它读取 skills 的位置（多数是 `~/.claude/skills/` 或项目内的 `.skills/`）。CLI 也要在那台机器上可用：

```bash
git clone https://github.com/qiangsi/mayfly.git ~/mayfly
alias mayfly="node ~/mayfly/bin/mayfly.mjs"
```

**其他 Agent**

任何能读 `SKILL.md` 的运行时都可以用。frontmatter 里的 `name` 和 `description` 就是它的触发条件。

## 前提：broker 已经在跑

Skill 只负责"怎么用"，不负责"怎么部署"。broker 必须先在某台属于你的机器上起来，并且这台上已经注册过 passkey。见仓库根的安装章节。

## 文件

```
SKILL.md              触发条件、术语、完整流程、Agent 行为约束
references/deploy-linux.md   systemd、Caddy、Tailscale、防火墙、备份
references/security.md       信任模型、P0 能保证与不能保证、上线清单、应急
```

`SKILL.md` 按需加载 references。两万字的细节不塞进触发文件，避免每次调用都摊开。
