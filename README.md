<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/logo-dark.svg">
  <img src="docs/readme/logo-light.svg" width="88" height="88" alt="">
</picture></p>

<h1 align="center">Zotero Plugins Atlas</h1>

<p align="center"><strong>Every Zotero plugin, checked before you install.</strong><br>
zoteroplugins.org reads the code of each plugin's release file and tells you what it does, what it
needs from you and where it sends your data, with the evidence one click away.</p>

<p align="center">
  <a href="https://zoteroplugins.org/browse"><strong>Browse the catalogue</strong></a> ·
  <a href="https://zoteroplugins.org/how-we-grade">How we grade</a> ·
  <a href="https://zoteroatlas.com">Zotero Atlas</a>, the catalogue inside Zotero
</p>

<p align="center">
  <!-- census:badge --><a href="https://zoteroplugins.org/state-of-zotero-plugins"><img src="https://img.shields.io/badge/plugins%20tracked-2%2C282-5b3fc4" alt="2,282 plugins tracked"></a><!-- /census:badge -->
  <a href="LICENSE"><img src="https://img.shields.io/badge/code-MIT-777" alt="Code: MIT"></a>
  <a href="data/LICENSE"><img src="https://img.shields.io/badge/data-CC%20BY%204.0-2f6fdb" alt="Data: CC BY 4.0"></a>
</p>

<p align="center"><img src="docs/readme/browse.png" width="880" alt="The catalogue's Browse page: a search box, filters for Zotero version, local models and API keys, the count of plugins at each grade, and plugin cards, each with its grade and the reason for it"></p>

## By the numbers

<!-- Between the census: markers, `pnpm atlas profile` rewrites the text every night: edit
     pipeline/src/profile/readme.ts, not the text. -->
<!-- census:numbers -->
Counted by the census on 10 December 2026. This section is rewritten every night.

- **2,282** Zotero plugins tracked on GitHub
- **1,840** listed in the catalogue
- **558** installed in a live Zotero and watched: 531 did just what they said

| Grade | Means | Plugins | Share |
| :---: | --- | ---: | ---: |
| [**A+**](https://zoteroplugins.org/browse?grade=A%2B) | Recommended, tested in Zotero | 170 | 9% |
| [**A**](https://zoteroplugins.org/browse?grade=A) | Recommended | 813 | 44% |
| [**B**](https://zoteroplugins.org/browse?grade=B) | Use with care | 736 | 40% |
| [**C**](https://zoteroplugins.org/browse?grade=C) | Not recommended | 97 | 5% |
| [**–**](https://zoteroplugins.org/browse?grade=%E2%80%93) | Not graded yet | 24 | 1% |

### Popular plugins we don't recommend

Some of the most downloaded Zotero plugins are graded C. Each card shows the evidence, and its developer can respond on it.

| Plugin | GitHub downloads | Graded C because |
| --- | ---: | --- |
| [Ethereal Reference](https://zoteroplugins.org/p/zotero-reference) | 8.1M | it runs encrypted code we can't read |
| [Ethereal Style](https://zoteroplugins.org/p/zotero-style) | 2.0M | its code is obfuscated: deliberately scrambled, so we couldn't check all of it, and 1 more finding |
| [llm-for-zotero](https://zoteroplugins.org/p/llm-for-zotero) | 1.1M | its AI agent can run commands and code on your computer; by default its JavaScript runs without asking you |
| [Awesome GPT](https://zoteroplugins.org/p/zotero-gpt) | 628k | it runs encrypted code we can't read, and 2 more findings |
| [Zotero IF](https://zoteroplugins.org/p/zotero-if) | 606k | its code is obfuscated: deliberately scrambled, so we couldn't check all of it |
| [AI Paper Chat](https://zoteroplugins.org/p/paper-chat-for-zotero) | 388k | updates itself outside Zotero's updater |
| [Garden](https://zoteroplugins.org/p/garden-for-zotero) | 301k | it installs other add-ons |
| [Doc2X AI文档翻译解析插件](https://zoteroplugins.org/p/doc2xzoteroplugin9) | 204k | its code is obfuscated: deliberately scrambled, so we couldn't check all of it |
| [Nutstore](https://zoteroplugins.org/p/zotero-plugin-nutstore) | 160k | its code is obfuscated in a bundled package (\@nutstore/sso-js), not in the plugin's own code |

[All 97 plugins graded C](https://zoteroplugins.org/browse?grade=C)
<!-- /census:numbers -->

## What it checks

A census finds Zotero plugins on GitHub (a full search every week) and checks them again every
night. For every listed one the catalogue downloads the release file you would install, reads all of
its code without running it, and writes a card:

- **Where your data goes.** Every destination in the plugin's own code and who runs it: the
  developer, a known service, or a server we couldn't identify. Text or keys sent over plain
  `http://` are flagged.
- **What it can do on your computer.** Launching programs, downloading and running code, installing
  other add-ons, turning off security settings, writing to Zotero's database directly.
- **Whether the code can be read.** Obfuscated or encrypted code, hidden characters, and who
  uploaded the release file.
- **What it needs from you.** A key or sign-in of your own, a local model, or nothing.
- **Whether it works with your Zotero.** Compatibility with each Zotero version, and for some
  plugins a live test in a throwaway Zotero.

The worst finding sets the grade: **A+** (recommended, and behaved as its card says in a live
Zotero), **A** (recommended: every code check came out low), **B** (use with care: read why
first) or **C** (not recommended). The rules, finding by finding:
[docs/methodology.md](docs/methodology.md).

## For plugin developers

- [For developers](https://zoteroplugins.org/developers): how to see what holds your plugin's
  grade back.
- Check your plugin before you release it: [the plugin check](pipeline/check-action/README.md) runs
  these checks on the `.xpi` you just built, in your CI (`uses: iliasbeshimov/zoteroplugins.org@check-v1`)
  or on your computer, and sends nothing anywhere.
- Think a finding is wrong? [Respond to your card](https://github.com/iliasbeshimov/zoteroplugins.org/issues/new?template=card-response.yml).
  Your response is published on the card, and a fix to a check goes into the scanner for every plugin.
- Graded A or B? Your card has a badge for your README.

## Open data

Everything on the site is built from this repository. The data is CC BY 4.0: curated listings
in `data/plugins/`, every analysis in `data/generated/`, and the catalogue as JSON at
[zoteroplugins.org/api/plugins.json](https://zoteroplugins.org/api/plugins.json).

If the catalogue saved you time, a star helps other people find it.

## Layout

```
schema/     zod schemas + generated JSON Schema (schema/json/) shared by pipeline and site
pipeline/   the `atlas` CLI: ingest → fetch → analyze → provenance → enrich → score → build-data
site/       Astro + Tailwind static site
data/
  plugins/     <slug>.yaml: curated, human-edited listing and review data
  generated/   <slug>/plugin.json and <slug>/<version>.json: machine output, committed for audit
docs/       methodology: how plugins are checked and graded
zotero-atlas/        the Zotero Atlas plugin: finds and installs plugins from the directory inside Zotero (site/ is zoteroatlas.com)
install-link-blocker/ the Install Link Blocker plugin
```

`.cache/` (git-ignored) holds downloaded `.xpi` files, API responses and READMEs, content-addressed
by SHA-256.

## Development

Requires Node ≥ 22.12 (CI uses 24) and pnpm 10.

```sh
pnpm install
cp .env.example .env        # add GITHUB_TOKEN (read-only); ANTHROPIC_API_KEY only for enrichment

pnpm atlas --help           # pipeline CLI
pnpm atlas census           # find every Zotero plugin on GitHub (no LLM)
pnpm atlas profile          # profile + scorecard for every listed plugin (no LLM)
pnpm atlas profile -p zotero-pdf-translate   # one plugin
pnpm atlas regress          # before changing the analyzer or rules: every label change, offline
pnpm atlas catalog          # data/generated/catalog.json, what the Zotero Atlas plugin reads
pnpm site:dev               # local site
pnpm verify                 # lint, type check, tests, schema check, site build (same as CI)
pnpm schema:generate        # after editing schema/src/*
```

## Docs

- [docs/methodology.md](docs/methodology.md): what each check looks at and how the grade is set
- [pipeline/src/profile/score.ts](pipeline/src/profile/score.ts): the rule table, in code
- [sandbox/README.md](sandbox/README.md): the live test in a throwaway Zotero

## License

Code: [MIT](LICENSE). Data in `data/`: [CC BY 4.0](data/LICENSE).
