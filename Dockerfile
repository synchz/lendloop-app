# LendLoop web app, local reviewer route only. NOT RUN: Docker is not installed on
# the host where this was written, and the base image tag has not been pulled.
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
