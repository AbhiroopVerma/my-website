# abhiroopverma.com

Personal site of Abhiroop Verma. Plain HTML, CSS and JS. No build step, hosted on GitHub Pages.

```
index.html     all the content
styles.css     design tokens at the top, then one block per section
main.js        hero value-iteration field, project visuals, small interactions
404.html       not-found page
CNAME          custom domain for GitHub Pages
assets/        favicon (put your photo / CV / og image here)
```

Run locally: `python3 -m http.server` in this folder, then open http://localhost:8000.

## Placeholders to fill

Search `PLACEHOLDER` in `index.html`:

- Photo for the About section (`assets/me.jpg`)
- CV PDF (`assets/Abhiroop_Verma_CV.pdf`)
- Repo / demo links for Pitwall, AeroCast, GPT-2 and Cliffhanger
- A singing recording link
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
