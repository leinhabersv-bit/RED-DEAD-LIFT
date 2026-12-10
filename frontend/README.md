# Red Dead Lift frontend

[Red Dead Lift Frontier](https://red-dead-lift-frontier.vercel.app/) is the production site. The Vercel project builds from the repository root on pushes to GitHub’s `main` branch. It serves the Vite frontend and the existing FastAPI app on the same origin.

- Edit `index.html` for the page title, favicon, and sharing metadata.
- Edit `src/App.tsx` for the homepage and movement setup guides.
- Edit `src/App.css` and `src/index.css` for the visual design. Site imagery lives in `public/`.

From this directory, use Node.js 24:

```sh
npm ci
npm run dev
```

Run `npm run lint`, `npm run test:api`, and `npm run build` before merging frontend changes. For the fixture API, see [mock development](../docs/MOCK_DEVELOPMENT.md).

The movement library reads `GET /api/info`. `GET /health` checks the API.
For local development, start the API from the repository root in a second terminal:

```sh
.venv/bin/python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8011
```

Vite proxies these two endpoints to port 8011. The built-in setup guides remain available when the API is offline.
