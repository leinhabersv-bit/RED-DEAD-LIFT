# SafeMove synthetic demonstration

From the repository root, run:

```sh
npm --prefix frontend ci
npm --prefix frontend run demo:build
npm --prefix frontend run demo:serve
```

Open http://127.0.0.1:4174/. Install dependencies and build before the event.
The built demo serves from frontend/demo/dist. It needs only a local HTTP
server and works with the internet disconnected after setup.

1. Show the synthetic squat result, then switch to the low-confidence and
   missing-observations scenarios to demonstrate abstention.
2. Select the safety restriction and show that practice and audio are withheld.
3. Select provider unavailable and show the local text fallback. Outputs are
   fixtures with providers offline.
4. Choose any of the five movement protocols in the research preview. Show
   phase labels and measurement limits. Use squat to show forecast abstention.
5. Click Stop session to clear the current view and begin a fresh example.

The demo reuses the P2 squat handoff and the existing P4 research fixture.
No login, real data input, camera, live SDK, or provider credential is required.
Its Content Security Policy blocks network connections from the page. The
normal Vercel build still publishes frontend/dist, a separate directory.
