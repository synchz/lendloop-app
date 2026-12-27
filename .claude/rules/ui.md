---
paths:
  - "app/**"
  - "components/**"
  - "features/**"
---

# UI rules

- Respect server/client component boundaries; no direct database access.
- UI may hide actions the user cannot take, but must show the Convex error when it refuses.
- WCAG 2.2 AA: keyboard operable, visible focus, labelled inputs with linked errors, `role="status"` for async results, status shown with text not colour alone, reduced motion respected.
- Every view has loading, empty, error, success and permission-denied states.
