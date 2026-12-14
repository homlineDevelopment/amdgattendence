# Build stage
FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml ./
COPY src ./src
COPY assets ./assets
RUN cargo build --release

# Runtime stage (small image)
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/target/release/amdg-portal /usr/local/bin/amdg-portal
ENV PORT=8080
EXPOSE 8080
CMD ["amdg-portal"]
