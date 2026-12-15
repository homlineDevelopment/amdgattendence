# Build the React frontend
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Build the Rust server
FROM rust:1-bookworm AS build
WORKDIR /app
COPY rust/Cargo.toml ./
COPY rust/src ./src
COPY rust/assets ./assets
RUN cargo build --release

# Runtime (small image)
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/target/release/amdg-portal /usr/local/bin/amdg-portal
COPY --from=web /web/dist /app/frontend/dist
ENV PORT=8080 FRONTEND_DIR=/app/frontend/dist
EXPOSE 8080
CMD ["amdg-portal"]
