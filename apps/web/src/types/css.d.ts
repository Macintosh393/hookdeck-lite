// Lets TypeScript accept `import './globals.css'` without the next-env.d.ts that `next build`
// generates, so `pnpm typecheck` works on a fresh clone.
declare module '*.css';
