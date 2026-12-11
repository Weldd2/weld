# Weld

**English** · [Français](README.fr.md)

Markdown documentation you can edit in the browser **or** locally: the source of truth is a Git repository that Weld hosts itself. No dependency on GitHub, GitLab or Codeberg.

- **Publish** in the interface = a commit on `main`.
- **Save draft** = a commit on `draft/<user>`, invisible to other readers.
- **Locally**: `git clone`, edit (or let your AI edit), `git push`.
- When the same page is modified concurrently, Weld merges automatically when it can; otherwise it shows a resolution screen (published version / your version).

The interface itself is in French.

## Running

Requirements: Node ≥ 22.18 and Git ≥ 2.38. The server has no npm dependencies at runtime.

```bash
npm install
npm run build
npm start          # http://localhost:4680
```

On first launch, the interface asks you to create the administrator account. Other accounts are then created from "Comptes".

With Docker:

```bash
docker build -t weld .
docker run -p 4680:4680 -v weld-data:/data weld
```

## Configuration

| Variable    | Default  | Purpose                                                  |
| ----------- | -------- | -------------------------------------------------------- |
| `PORT`      | `4680`   | HTTP port                                                |
| `WELD_DATA` | `./data` | Data folder: the `docs.git` repository, accounts, secret |

Backing up Weld means backing up this folder. In production, put Weld behind an HTTPS reverse proxy (Git credentials are sent as HTTP Basic).

## Self-hosting on a VPS

You need a VPS with Docker, a domain name pointing to it (here `docs.example.com`), and ports 80 and 443 open.

**1. Start Weld**, reachable only from the server itself:

```bash
git clone https://github.com/Weldd2/weld.git && cd weld
docker build -t weld .
docker run -d --name weld --restart unless-stopped \
  -p 127.0.0.1:4680:4680 -v weld-data:/data weld
```

**2. Put an HTTPS reverse proxy in front.** The simplest is [Caddy](https://caddyserver.com/docs/install), which obtains and renews the certificate on its own. In `/etc/caddy/Caddyfile`:

```
docs.example.com {
	reverse_proxy 127.0.0.1:4680
}
```

then `sudo systemctl reload caddy`.

With nginx, two settings are needed on top of `proxy_pass`: `proxy_set_header X-Forwarded-Proto $scheme;` (without it, the session cookie is not marked `Secure`) and `client_max_body_size 0;` (otherwise large `git push` requests are rejected).

**3. Create the administrator account** by opening `https://docs.example.com` right after launch: as long as no account exists, the first visitor can create it.

**Back up**: everything lives in the `weld-data` volume.

```bash
docker run --rm -v weld-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/weld-$(date +%F).tar.gz -C /data .
```

**Update**: the data stays in the volume.

```bash
git pull && docker build -t weld .
docker rm -f weld
docker run -d --name weld --restart unless-stopped \
  -p 127.0.0.1:4680:4680 -v weld-data:/data weld
```

## Working locally

```bash
git clone http://<user>@<host>:4680/git/docs.git
```

The credentials are those of your Weld account. Pushing to `main` publishes; pushing to `draft/<user>` feeds your draft in the interface.

## Importing existing documentation

**Markdown files**: the "Importer" button in the sidebar (several `.md` files at once, published directly), or in bulk by copying them into a clone and running `git push`. Images referenced with relative paths (`![](assets/diagram.png)`) show up in the editor as soon as they are in the repository.

**Confluence**: export the space as HTML (*Space settings > Export space > HTML*), then convert the zip into a clone of the repository:

```bash
git clone http://<user>@<host>:4680/git/docs.git
npm run import:confluence -- confluence-export.zip docs/      # or docs/some-subfolder
cd docs && git add . && git commit -m "Confluence import" && git push
```

Without export permission, read access is enough when going through the REST API (Confluence Data Center, personal access token):

```bash
CONFLUENCE_TOKEN=... npm run import:confluence -- --api https://confluence.example.com --space KEY docs/
```

The page hierarchy is preserved (`page.md` + a `page/` folder for its sub-pages), links between pages are rewritten, and referenced images and attachments are copied to `assets/confluence/`. Code and info/note/warning macros are converted; other macros are reduced to their content. Existing files are not overwritten without `--force`.

## Development

```bash
npm run dev        # API on :4680, Vite interface on :5173
npm run typecheck
```

- `server/` — framework-free Node HTTP server: JSON API, Git operations on a bare repository (`git.ts`), Git HTTP service (`githttp.ts`), accounts (`auth.ts`).
- `src/` — Vue 3 + Tiptap interface.
