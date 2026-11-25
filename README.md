# Mark Cleaner

Free, fully client-side (HTML/CSS/JS) tool to inspect and strip image metadata, remove the visible Gemini sparkle, and erase small regions. Nothing is uploaded.

Deploy: push to GitHub, then Settings → Pages → Source: "GitHub Actions" (or "Deploy from branch" / root). Open `index.html` locally to try it.

Not included: invisible watermark (SynthID etc.) removal, video, audio — those need GPU models. Sparkle alpha maps come from
[wiltodelta/remove-ai-watermarks](https://github.com/wiltodelta/remove-ai-watermarks) (Apache-2.0). Use only on content you own.
