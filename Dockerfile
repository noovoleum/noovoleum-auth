# Build: bun install && bun run build (dist/ holds the bundled server + web). Runtime needs only node + pg.
FROM node:24-alpine
WORKDIR /app
COPY dist ./dist
USER node
EXPOSE 3998
CMD ["node", "dist/server/server/main.js"]
