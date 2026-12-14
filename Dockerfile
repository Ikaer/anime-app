# Next 16 requires Node 20.9+ (Node 18 is no longer supported); 22 is the
# current LTS and matches the dev machines.
FROM node:22-alpine AS base

# Install dependencies only when needed
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Install dependencies based on the preferred package manager
COPY package.json package-lock.json* ./
RUN npm ci

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app

# Cache busting argument - change this value to force rebuild
ARG BUILD_DATE=default
RUN echo "Build date: $BUILD_DATE" && echo "Timestamp: $(date)" > /tmp/buildinfo

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Force cache invalidation by adding current timestamp to build
RUN echo "Source copied at: $(date)" >> /tmp/buildinfo

# Next.js collects completely anonymous telemetry data about general usage.
ENV NEXT_TELEMETRY_DISABLED 1

RUN npm run build

# Production image, copy all the files and run next
FROM base AS runner
WORKDIR /app

ENV NODE_ENV production
ENV NEXT_TELEMETRY_DISABLED 1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Copy public directory and set permissions
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

# Set the correct permission for prerender cache
RUN mkdir .next
RUN chown nextjs:nodejs .next

# Automatically leverage output traces to reduce image size
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Create app directories for data, config, and logs
RUN mkdir -p /app/data /app/logs

# Don't switch to nextjs user - we'll handle this in docker-compose
# USER nextjs

EXPOSE 3000

ENV PORT 3000
ENV HOSTNAME "0.0.0.0"

# The commit this image was built from, read by GET /api/anime/version — what
# scripts/wait-deploy.js waits for. Declared last so it invalidates no layer above.
ARG GIT_SHA
ENV APP_VERSION=$GIT_SHA

# server.js is created by next build from the standalone output
CMD ["node", "server.js"]
