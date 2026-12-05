# Contributing

Thanks for taking the time to improve Blindtest.

## Getting started

```bash
npm run install:all
npm run dev
```

The client runs on <http://localhost:5173> and proxies `/api` and `/socket.io`
to the server on <http://localhost:3001>.

## Before opening a pull request

1. `npm test --prefix server` must pass.
2. `npm run build --prefix client` must succeed.
3. Keep the code and comments in English.
4. Do not commit `.env` files, editor settings, or build output.

## Code style

- ES modules everywhere (`import` / `export`), no CommonJS.
- Two-space indentation, semicolons, single quotes in JavaScript.
- Prefer small, focused functions over class inheritance.
- Server code is plain Node.js; keep game rules inside `server/src/gameEngine.js`.
- New UI components go in `client/src/components/` and should reuse the CSS
  custom properties defined in `client/src/index.css` instead of hard-coded
  colors.

## Commits

Use short, imperative subject lines, optionally with a Conventional Commits
prefix:

```
feat: add a 90s playlist
fix: skip rounds already answered by every player
docs: correct the deployment section
```

## Reporting bugs

Include the steps to reproduce, what you expected, what happened, and the
browser or Node.js version. Logs from the server terminal are helpful for
real-time issues.

## Security

Please do not open a public issue for a vulnerability. Report it privately to
the repository owner.

## License

By contributing you agree that your work is released under the MIT License
described in [LICENSE](LICENSE).
