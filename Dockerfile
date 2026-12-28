# LendLoop web app, local reviewer route only. Built and started on a Linux Docker
# host (Docker 29.9.2, Compose v5.6.1) on commit 14f359a.
# No secret is baked in: only the public NEXT_PUBLIC_* names are build arguments.
FROM node:24.24.0-bookworm-slim

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

WORKDIR /app

COPY package.json package-lock.json ./
# The build needs the development dependencies (TypeScript, ESLint config).
RUN npm ci --include=dev

COPY . .

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
ARG NEXT_PUBLIC_CONVEX_URL=
ARG NEXT_PUBLIC_CLERK_SIGN_IN_URL=
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_CONVEX_URL=$NEXT_PUBLIC_CONVEX_URL \
    NEXT_PUBLIC_CLERK_SIGN_IN_URL=$NEXT_PUBLIC_CLERK_SIGN_IN_URL

RUN npm run build \
 && chown -R node:node /app

USER node
EXPOSE 3000
CMD ["npx", "next", "start", "-H", "127.0.0.1", "-p", "3000"]
