# tiny-deepseek

Run a 284B-parameter DeepSeek mixture-of-experts model on an ordinary x86 server with no GPU, and talk to it through a small web chat page or an OpenAI-compatible API.

"Tiny" describes the setup, not the model. It is slow, and it is meant for people who want a large model on their own hardware and can wait for it.

## What is in this repository

This repository is packaging, a chat page and documentation:

- a Docker Compose file that installs and runs the engine
- a container image for the build and runtime tools
- a chat page written in plain HTML, CSS and JavaScript, with no build step and no external requests
- a Caddy configuration that adds password protection in front of the page and the API

It does **not** contain the inference engine or any model weights. Both are downloaded on your machine during setup. The engine is [llama-modchip](https://github.com/synchopate/llama-modchip), a patched build of [llama.cpp](https://github.com/ggml-org/llama.cpp), and the work of making this model run on a CPU belongs to those projects.

## Requirements

| Item | Needed |
| --- | --- |
| CPU | x86-64 with AVX2 or newer |
| Memory | about 64 GB of RAM at a 32K context |
| Disk | about 57 GiB for the model (3 GGUF shards), plus room for the engine, its build files and the container image |
| Software | Linux, Docker with the Compose plugin, `make` |
| Network | access to GitHub and Hugging Face during setup |

The model is the "MaxQ-Fractal" GGUF build of DeepSeek-V4-Flash-0731, published at [Synchopate/DeepSeek-V4-Flash-0731-MaxQ-Fractal-64GB-CPU-GGUF](https://huggingface.co/Synchopate/DeepSeek-V4-Flash-0731-MaxQ-Fractal-64GB-CPU-GGUF). It has 284B parameters in total, of which about 13B are active for any one token.

## Quick start

```sh
git clone https://github.com/BaseMax/tiny-deepseek
cd tiny-deepseek
make setup
```

`make setup` creates `.env` from `.env.example` if you have none, builds the image, clones the engine and runs its installer. The download is large, so run it somewhere it will not be interrupted, such as inside `tmux`.

The setup command was derived from the installer flags that upstream documents. If the installer has changed since, check the [llama-modchip README](https://github.com/synchopate/llama-modchip) and adjust the `setup` service in `compose.yaml`.

Before the first start, choose a password for the web page:

```sh
make passwd
```

Type the password twice. Copy the line that starts with `$2a$` into `.env`, **keeping the single quotes** so that the `$` characters are not treated as variables:

```sh
WEB_HASH='paste-the-hash-here'
```

Then start everything:

```sh
make up
make logs
```

Loading the model takes a while. The page is available at <http://127.0.0.1:8080> straight away, and its status chip changes to "Ready for questions" when the model has loaded. The user name is the value of `WEB_USER`, which is `chat` by default.

| Command | What it does |
| --- | --- |
| `make setup` | build the image, fetch the engine and the model |
| `make up` | start the engine and the web server in the background |
| `make down` | stop and remove the containers, keeping the downloads |
| `make logs` | follow the logs of both services |
| `make health` | show container state and query the engine's `/health` |
| `make passwd` | create a password hash for the web server |

## Configuration

All settings live in `.env`. Run `make up` again after changing one.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MODCHIP_HOME` | `./data` | host directory for the engine clone (`repo/`) and the model workspace (`workspace/`) |
| `PORT` | `8789` | engine API port, published on `127.0.0.1` only |
| `CTX_SIZE` | `32768` | context length in tokens |
| `UBATCH_SIZE` | `512` | physical batch size used while processing the prompt |
| `MEMORY_LIMIT` | `58g` | memory cap of the engine container, with no additional swap allowance |
| `PRESET` | `dsv4-maxq` | installer preset; upstream also offers `dsv4-vq3` and `dsv4-fractal` |
| `WEB_BIND` | `127.0.0.1` | host address the web server listens on |
| `WEB_PORT` | `8080` | host port of the web server |
| `WEB_USER` | `chat` | user name for the web page and the proxied API |
| `WEB_HASH` | empty | password hash from `make passwd` |

Only the `dsv4-maxq` preset matches the model and the figures described here. If you pick another preset or move `PORT`, run `make setup` again so the installer regenerates its start script.

`MODCHIP_HOME` can point to another disk, for example `MODCHIP_HOME=/srv/models/tiny-deepseek`. The containers run as root, so files created there are owned by root.

## Putting it behind Caddy

`make up` already runs [Caddy](https://github.com/caddyserver/caddy) with the configuration in `proxy/Caddyfile`. It serves the chat page, forwards `/v1/*` and `/health` to the engine, and asks for a user name and password on every request.

By default it speaks plain HTTP on the loopback address, which is right for local use or an SSH tunnel:

```sh
ssh -L 8080:127.0.0.1:8080 you@server.example.com
```

To expose it on the internet, use HTTPS. Basic authentication over plain HTTP sends the password readably. There are two options:

1. Keep the defaults and point a web server or load balancer that already handles TLS at `127.0.0.1:8080`.
2. Let this Caddy obtain certificates itself. In `proxy/Caddyfile`, delete the `auto_https off` line and replace `:8080` with your host name, such as `chat.example.com`. In `compose.yaml`, publish ports `80:80` and `443:443` for the `web` service in place of the existing mapping, and mount a named volume at `/data` so certificates survive restarts.

To generate a password hash without `make`:

```sh
docker run --rm -it caddy:2-alpine caddy hash-password
```

The engine port itself has no authentication. It is published on the loopback address only, and it should stay that way.

## Using the API

Through Caddy, with the password (curl prompts for it):

```sh
curl -N -u chat http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [{"role": "user", "content": "Name three uses for a paperclip."}],
    "max_tokens": 128,
    "stream": true
  }'
```

From the server itself you can also call the engine directly, at `http://127.0.0.1:8789/v1/chat/completions`, without a password. The answer arrives as server-sent events; set `"stream": false` to receive one JSON document at the end, and allow for a long client timeout.

Client libraries that speak the OpenAI API need a base URL ending in `/v1`. Behind Caddy they must also be able to send basic authentication.

## Expected speed

On a 16-core AVX2 virtual machine, generation ran at about **1 token per second**. That is the only measurement this project has, and your machine will differ. At that rate, 300 tokens take about five minutes. Reading a long prompt adds to the wait before the first token.

To keep it bearable, ask focused questions, lower "Longest answer" under Options in the chat page, and start a new chat when the topic changes, because the whole conversation is sent with each question.

The conversation is stored in your browser's local storage. "New chat" deletes it.

## Troubleshooting

**The chip says "Engine not running yet" or "Engine unreachable".** Run `make health` and `make logs`. Right after `make up` this is normal for a short time.

**The chip stays on "Loading the model".** Loading reads tens of gigabytes from disk. Watch `make logs`; slow disks make it much longer.

**The engine container exits or restarts repeatedly.** Check that `make setup` finished without errors and that `start_server.sh` exists in `data/repo/` (or under your `MODCHIP_HOME`). An exit with code 137 usually means it ran out of memory: close other programs or lower `CTX_SIZE`.

**`make up` says `WEB_HASH` is empty.** Run `make passwd` and paste the result between the single quotes in `.env`.

**The password is always rejected.** Make sure the hash in `.env` is inside single quotes and complete, then run `make up` again.

**Illegal instruction on start.** The CPU, or the virtual machine's CPU model, does not expose AVX2. On a virtual machine, pass the host CPU through.

**The installer fails or rejects an option.** The setup command in `compose.yaml` was derived from the flags documented by upstream (`--workspace`, `--prebuilt`, `--preset`, `--yes`, `--port`). Upstream can change them at any time, so read the [llama-modchip README](https://github.com/synchopate/llama-modchip) and adjust the `setup` service to match.

## Credits and licences

| Component | Authors | Licence |
| --- | --- | --- |
| [llama-modchip](https://github.com/synchopate/llama-modchip) | Synchopate | Apache-2.0 |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | the ggml authors and contributors | MIT |
| DeepSeek-V4-Flash | [DeepSeek AI](https://huggingface.co/deepseek-ai) | MIT |
| [MaxQ-Fractal GGUF build](https://huggingface.co/Synchopate/DeepSeek-V4-Flash-0731-MaxQ-Fractal-64GB-CPU-GGUF) | Synchopate | see the model page |
| [Caddy](https://github.com/caddyserver/caddy) | the Caddy authors | Apache-2.0 |

The files in this repository (packaging, chat page and documentation) are released under the [MIT licence](LICENSE), Copyright (c) 2026 Seyyed Ali Mohammadiyeh (MAX BASE). That licence covers only these files. Each downloaded component keeps its own licence.

This is an independent project. It is not affiliated with or endorsed by any of the projects or organisations listed above.
