# Weld

**Français** · [English](README.en.md)

Documentation en Markdown, éditable dans le navigateur **ou** en local : la source de vérité est un dépôt Git que Weld héberge lui-même. Aucune dépendance à GitHub, GitLab ou Codeberg.

- **Publier** dans l'interface = un commit sur `main`.
- **Enregistrer le brouillon** = un commit sur `draft/<utilisateur>`, invisible pour les autres lecteurs.
- **En local** : `git clone`, on édite (ou on laisse son IA éditer), `git push`.
- En cas de modification concurrente d'une même page, Weld fusionne automatiquement quand c'est possible, sinon il affiche un écran de résolution (version publiée / votre version).

## Lancer

Prérequis : Node ≥ 22.18 et Git ≥ 2.38. Le serveur n'a aucune dépendance npm à l'exécution.

```bash
npm install
npm run build
npm start          # http://localhost:4680
```

Au premier lancement, l'interface demande de créer le compte administrateur. Les autres comptes se créent ensuite depuis « Comptes ».

Avec Docker :

```bash
docker build -t weld .
docker run -p 4680:4680 -v weld-data:/data weld
```

## Configuration

| Variable    | Défaut   | Rôle                                               |
| ----------- | -------- | -------------------------------------------------- |
| `PORT`      | `4680`   | Port HTTP                                          |
| `WELD_DATA` | `./data` | Dossier des données : dépôt `docs.git`, comptes, secret |

Sauvegarder Weld revient à sauvegarder ce dossier. En production, placez Weld derrière un reverse proxy HTTPS (les identifiants Git passent en HTTP Basic).

## Auto-héberger sur un VPS

Il faut un VPS avec Docker, un nom de domaine qui pointe dessus (ici `docs.exemple.com`) et les ports 80 et 443 ouverts.

**1. Lancer Weld**, accessible uniquement depuis le serveur lui-même :

```bash
git clone https://github.com/Weldd2/weld.git && cd weld
docker build -t weld .
docker run -d --name weld --restart unless-stopped \
  -p 127.0.0.1:4680:4680 -v weld-data:/data weld
```

**2. Mettre un reverse proxy HTTPS devant.** Le plus simple est [Caddy](https://caddyserver.com/docs/install), qui obtient et renouvelle le certificat tout seul. Dans `/etc/caddy/Caddyfile` :

```
docs.exemple.com {
	reverse_proxy 127.0.0.1:4680
}
```

puis `sudo systemctl reload caddy`.

Avec nginx, deux réglages sont nécessaires en plus du `proxy_pass` : `proxy_set_header X-Forwarded-Proto $scheme;` (sans lui, le cookie de session n'est pas marqué `Secure`) et `client_max_body_size 0;` (sinon les `git push` volumineux sont refusés).

**3. Créer le compte administrateur** en ouvrant `https://docs.exemple.com` aussitôt après le lancement : tant qu'aucun compte n'existe, le premier visiteur peut le créer.

**Sauvegarder** : tout est dans le volume `weld-data`.

```bash
docker run --rm -v weld-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/weld-$(date +%F).tar.gz -C /data .
```

**Mettre à jour** : les données restent dans le volume.

```bash
git pull && docker build -t weld .
docker rm -f weld
docker run -d --name weld --restart unless-stopped \
  -p 127.0.0.1:4680:4680 -v weld-data:/data weld
```

## Travailler en local

```bash
git clone http://<utilisateur>@<hôte>:4680/git/docs.git
```

Les identifiants sont ceux du compte Weld. Pousser sur `main` publie ; pousser sur `draft/<utilisateur>` alimente votre brouillon dans l'interface.

## Importer une documentation existante

**Fichiers Markdown** : bouton « Importer » de la barre latérale (plusieurs `.md` à la fois, publiés directement), ou en masse en les copiant dans un clone puis `git push`. Les images référencées en relatif (`![](assets/schema.png)`) s'affichent dans l'éditeur dès qu'elles sont dans le dépôt.

**Confluence** : exportez l'espace en HTML (*Paramètres de l'espace > Exporter l'espace > HTML*), puis convertissez le zip vers un clone du dépôt :

```bash
git clone http://<utilisateur>@<hôte>:4680/git/docs.git
npm run import:confluence -- export-confluence.zip docs/      # ou docs/un-sous-dossier
cd docs && git add . && git commit -m "Import Confluence" && git push
```

Sans droit d'export, un droit de lecture suffit en passant par l'API REST (Confluence Data Center, jeton d'accès personnel) :

```bash
CONFLUENCE_TOKEN=... npm run import:confluence -- --api https://confluence.exemple.com --space CLE docs/
```

La hiérarchie des pages est conservée (`page.md` + dossier `page/` pour ses sous-pages), les liens entre pages sont réécrits, les images et pièces jointes référencées sont copiées dans `assets/confluence/`. Les macros code et info/note/avertissement sont converties ; les autres macros sont réduites à leur contenu. Les fichiers déjà présents ne sont pas écrasés sans `--force`.

## Développement

```bash
npm run dev        # API sur :4680, interface Vite sur :5173
npm run typecheck
```

- `server/` — serveur HTTP Node sans framework : API JSON, opérations Git sur dépôt bare (`git.ts`), service Git HTTP (`githttp.ts`), comptes (`auth.ts`).
- `src/` — interface Vue 3 + Tiptap.
