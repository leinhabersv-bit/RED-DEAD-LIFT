# Red Dead Lift frontend

[Red Dead Lift Frontier](https://red-dead-lift-frontier.vercel.app/) is the production site. The Vercel project builds this directory on pushes to GitHub’s `main` branch.

- Edit `index.html` for the page title, favicon, and sharing metadata.
- Edit `src/App.tsx` for the homepage and movement setup guides.
- Edit `src/App.css` and `src/index.css` for the visual design. Site imagery lives in `public/`.

From this directory, use Node.js 24:

```sh
npm ci
npm run dev
```

Run `npm run lint`, `npm run test:api`, and `npm run build` before merging frontend changes. For the fixture API, see [mock development](../docs/MOCK_DEVELOPMENT.md).
