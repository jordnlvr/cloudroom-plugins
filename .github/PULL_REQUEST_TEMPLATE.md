## Summary

- What changed and why?

## Affected plugins

- [ ] `room-plugin-thread-activity`
- [ ] `room-plugin-project-palette`
- [ ] `room-plugin-project-autosort`
- [ ] New plugin / repo tooling

## Checklist

- [ ] `npx tsc --noEmit` passes with 0 errors
- [ ] Unit and fake-host tests pass (`node --experimental-strip-types --test ...`)
- [ ] `room-cli plugin build` succeeds and live UI verified in Light and Dark mode (if UI changed)
- [ ] `PLUGIN_OVERVIEW.md`, `README.md`, and `skills/*/SKILL.md` updated to match any surface/setting changes
- [ ] No secrets, personal paths, or `.bak-*` files staged
