# Mayfly · 浮钥

[简体中文](README.md) ｜ [繁體中文](README.zh-TW.md) ｜ **English** ｜ [日本語](README.ja.md)

> A mayfly lives a single day. The name is the design: credentials live for one TTL. In Chinese the project is called 浮钥 (fú yào) — "the floating key": one rises when needed, sinks when it is done.

A broker that issues **short-lived credentials** to rented cloud desktops, CI runners, and your own Linux machines.

An agent gets a handle that dies in fifteen minutes — not your GitHub token. The long-lived secret stays on your broker and never enters rented compute.

## Before you start

- A machine that is **yours**: a VPS, an old laptop, a NAS. The broker lives here.
- Node.js 22 or newer.
- A browser, plus a fingerprint / face / PIN already set up in the OS (Windows Hello, Touch ID, Android biometrics all work).

Install Node:

```powershell
# Windows
winget install OpenJS.NodeJS.LTS
```

```bash
# macOS
brew install node

# Ubuntu / Debian
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Check: `node -v` should print v22 or higher.

## Install

```bash
git clone https://github.com/qiangsi/mayfly.git
cd mayfly
node bin/mayfly.mjs serve --port 7419
```

No dependencies, no `npm install`. When you see `MAYFLY broker running`, it is up.

Everything is stored in `~/.mayfly/`. The first start generates `master.key` — **lose that file and your stored secrets are gone**. Back it up together with `secrets.enc`.

## First run

Open a second terminal and run these one at a time. Each one tells you what to do next.

**1. Register a key**

```bash
node bin/mayfly.mjs init
```

It prints a local link. Open it in a browser, click the button, touch the sensor. That key now signs every approval.

Register a second one on another device — so a lost phone does not lock you out.

**2. Store a secret**

```bash
node bin/mayfly.mjs secret add \
  --ref local/github-ro \
  --value ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx \
  --dest api.github.com \
  --roles repo:read
```

`--dest` is the only place this secret may go; `--roles` is what it may be used for. **Do not leave either blank** — blank means no restriction.

**3. Enroll the machine that will use it**

```bash
node bin/mayfly.mjs enroll --name claude-01
```

Same pattern: open the link, approve with your passkey. That machine now has an identity, and still no long-lived secret.

From a cloud desktop, point the CLI at your broker:

```bash
node bin/mayfly.mjs enroll --name claude-01 --server https://mayfly.example.com
```

**4. Ask for access**

```bash
node bin/mayfly.mjs request \
  --ref local/github-ro \
  --to api.github.com \
  --scope repo:read \
  --reason "read the PR list"
```

The approval page shows the reference, destination, scope, lifetime and reason. The signature covers that whole summary — change any field and it stops verifying.

**5. Use it**

```bash
node bin/mayfly.mjs call GET https://api.github.com/repos/owner/repo/pulls
```

Your credential shows up as `[REDACTED]` in the response. The real value is injected into the `Authorization` header on the broker. The agent never sees it.

**6. Throw it away**

```bash
node bin/mayfly.mjs revoke
```

No need to wait for the TTL.

## Demo on your own machine (no server)

To walk the whole path locally, no domain and no VPS needed.

```bash
# terminal 1
export MAYFLY_UPSTREAM_SCHEME=http        # PowerShell: $env:MAYFLY_UPSTREAM_SCHEME="http"
node examples/echo-server.mjs 7420        # a fake "internal service"
```

```bash
# terminal 2
node bin/mayfly.mjs serve --port 7419
node bin/mayfly.mjs init
node bin/mayfly.mjs secret add --ref local/demo \
  --value ghp_demo000000000000000000000000000000 \
  --dest 127.0.0.1:7420 --roles demo:read
node bin/mayfly.mjs enroll --name local-demo
node bin/mayfly.mjs request --ref local/demo --to 127.0.0.1:7420 --scope demo:read --reason "local demo"
node bin/mayfly.mjs call GET http://127.0.0.1:7420/echo
```

Approval links are printed when needed. If copying them is tedious, open these three parameterless shortcuts — they always point at the latest pending item:

- `http://localhost:7419/go/passkey`
- `http://localhost:7419/go/enroll`
- `http://localhost:7419/go/credential`

The response says `Bearer [REDACTED]`. Meanwhile `echo-server.mjs` prints the real value on its own terminal. Two screens side by side are the whole argument.

## Commands

| Command | What it does |
|---|---|
| `serve` | start the broker |
| `init` | register a passkey |
| `secret add` | store a secret reference (local only, never over HTTP) |
| `secret list` | list references, without values |
| `enroll` | enroll a device |
| `request` | request a handle |
| `call` | make a request through a handle |
| `revoke` | revoke the current handle immediately |
| `status` | show device and handle state |

Common flags: `--server http://host:7419`, `--port`, `--host`.

## Troubleshooting

**`node` not found**
Install Node 22, then reopen the terminal. On Windows, `winget install OpenJS.NodeJS.LTS` is the shortest path.

**The page says the link expired**
Make sure you just ran `init` / `enroll` / `request`. Tickets expire (30 minutes for registration, 10 for the rest). The `/go/...` shortcuts are the reliable option.

**Nothing happens on click, or "no authenticator available"**
This machine has no Windows Hello / fingerprint configured. Add a PIN or fingerprint in system settings, then retry.

**Use `localhost`, not `127.0.0.1`**
WebAuthn only accepts `localhost` or HTTPS. The CLI already rewrites printed links; watch out when you type one by hand.

**`git clone` / `git push` reset**
Direct GitHub access is often reset in some networks. Use a proxy: `git -c http.proxy=http://127.0.0.1:7890 clone ...`.

**Port already in use**
Try `--port 7420`.

**Lost your phone**
Approve with the second passkey. If both are gone, run `init` again on the broker; previously enrolled devices stop working.

## Security boundary

Guaranteed: no long-lived secret on rented disk; every use requires a signature bound to the exact request; handles are tied to one destination; revocation is immediate; everything is audited.

Not guaranteed: no attestation, so a stolen device file can impersonate a device; the broker is a single point of failure; only HTTP-style credentials are covered; response redaction is pattern-based and can miss unknown formats.

Full list and pre-launch checklist: [`skill/mayfly/references/security.md`](skill/mayfly/references/security.md). Linux deployment: [`skill/mayfly/references/deploy-linux.md`](skill/mayfly/references/deploy-linux.md).

## Use it as an Agent Skill

`skill/mayfly/` is a standard skill directory. Copy it into your skills root:

```bash
# Claude Code
cp -r skill/mayfly ~/.claude/skills/

# other agents: wherever they read skills from
```

From then on, when an agent needs a controlled resource it follows this flow on its own: `request`, then you touch the sensor once.

Four documents, four languages: `README.md` (Simplified Chinese), `README.zh-TW.md`, `README.en.md`, `README.ja.md`.

## Architecture

```mermaid
flowchart TB
  subgraph untrusted["untrusted: cloud desktop / CI / your Linux"]
    agent["agent process"]
    cli["mayfly CLI<br/>holds only client.json + session.json"]
  end

  subgraph edge["your boundary: your own VPS"]
    broker["mayfly broker<br/>listens on 7419, loopback only"]
    store[("state.json<br/>secrets.enc<br/>audit.jsonl")]
  end

  phone["phone / laptop<br/>passkey + Face ID"]
  target["internal API / SaaS"]

  agent -->|asks| cli
  cli -->|device credential<br/>request| broker
  phone -->|WebAuthn signature<br/>bound to request digest| broker
  broker --> store
  broker -->|injects secret, then egress| target
```

The rented side only ever holds two things: a device identity and a short-lived handle. `Authorization` is filled in on the broker.

## Relation to the design doc

`docs/P0-技术方案.md` is the full design. This repo implements it with two deliberate simplifications: device identity is a bearer secret rather than an mTLS certificate, and egress injection uses `mayfly call` rather than `HTTP_PROXY`. Both are marked as P1 upgrades.

## License

MIT
