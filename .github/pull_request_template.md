## Summary
- What changed and why?

## Verification
- [ ] `npm run check-secrets`
- [ ] `npm run typecheck` and `node test-lab/scripts/typecheck-agent.mjs`
- [ ] `npm test`
- [ ] `npm run check-licenses`
- [ ] `npm run build:ai` and clean v1 `npm run build`
- [ ] Website / Windows launcher smoke tests (if touched)

## Public-Repository & v1 Boundary Checklist
- [ ] No secrets, personal paths, or private customer CAD files included
- [ ] Clean v1 bundle remains AI-free and test-hook-free
- [ ] No new non-GPL-3.0-compatible runtime dependencies
