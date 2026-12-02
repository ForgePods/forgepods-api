FROM ghcr.io/coder/code-server:4.146.0 AS editor

FROM node:24-bookworm
COPY --from=editor /usr/lib/code-server /usr/lib/code-server
RUN install -d -o node -g node /workspace
ENV CS_DISABLE_PROXY=1
USER node
WORKDIR /workspace
EXPOSE 8080 3000
CMD ["/usr/lib/code-server/bin/code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "none", "--disable-telemetry", "/workspace"]
