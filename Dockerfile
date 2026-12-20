# Yamazumi hub: receives usage metadata from team members, refreshes pull requests,
# recomputes attribution and serves the web reports (/ demo, /app team data). Node's built-in TypeScript stripping and node:sqlite mean no
# build step and no npm dependencies.
FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY config ./config
COPY deploy/sql ./deploy/sql
COPY web ./web
RUN cd web && node build.cjs && node test-ui.cjs
ENV NODE_NO_WARNINGS=1
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
ENTRYPOINT ["node", "src/cli.ts"]
CMD ["hub", "serve", "--host", "0.0.0.0", "--db", "/data/hub.db", "--members", "/data/hub-members.json"]
