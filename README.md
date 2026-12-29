# abhiroopverma.com

Personal site of Abhiroop Verma. Plain HTML, CSS and JS. No build step, hosted on GitHub Pages.

```
index.html     all the content
styles.css     design tokens at the top, then one block per section
main.js        hero value-iteration field, Just for fun canvases, small interactions
projects.js    the playable canvas on each project card, one block per project
404.html       not-found page (styles in 404.css)
guard.js       loaded first: anti-framing, right-click / drag / Ctrl+S off
fonts.css      self-hosted fonts, framed-page styles
CNAME          custom domain for GitHub Pages
assets/        favicon (put your photo / CV / og image here)
               turn-image.bin is assets/demo.bin from the Turn-Image repo
               aerocast-flights.json is 40 rounds of 10 real flights from the AeroCast test set (2 late),
               scored by the repo's pipeline run offline, so with its synthetic wind direction
               gpt2-next-words.json is the top 3 next tokens, odds and attention from GPT-2 124M
               for 3 openings, 8 tokens deep (layout described in projects.js)
               midnight-heist.bin is the trained gallery thief from the Midnight-Heist repo
               (layout described above the Midnight Heist block in main.js)
```

Run locally: `python3 -m http.server` in this folder, then open http://localhost:8000.

## Placeholders to fill

Search `PLACEHOLDER` in `index.html`:

- (About portrait is rendered from `assets/me-mask.png`, a small greyscale cutout)
- GPT-2 repo link, Cliffhanger demo video
- A singing recording link (optional)
- Gym / running detail
- Social preview image (`assets/og.png`, 1200x630)

## Deploying

1. Repo Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
2. Custom domain: `abhiroopverma.com` (the CNAME file already sets this). Tick "Enforce HTTPS" once the certificate is issued.
3. DNS at OVHcloud for `abhiroopverma.com`:

| Subdomain | Type  | Target |
|-----------|-------|--------|
| (blank)   | A     | 185.199.108.153 |
| (blank)   | A     | 185.199.109.153 |
| (blank)   | A     | 185.199.110.153 |
| (blank)   | A     | 185.199.111.153 |
| (blank)   | AAAA  | 2606:50c0:8000::153 |
| (blank)   | AAAA  | 2606:50c0:8001::153 |
| (blank)   | AAAA  | 2606:50c0:8002::153 |
| (blank)   | AAAA  | 2606:50c0:8003::153 |
| www       | CNAME | abhiroopverma.github.io. |

Delete any existing A / AAAA records on the root and any existing `www` record first (OVH adds default ones pointing at its parking page).
