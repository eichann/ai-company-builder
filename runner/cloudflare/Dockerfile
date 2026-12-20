# The member's sandbox: the two official CLIs at fixed versions (the ones stage 0 ran, 12-19/20), nothing of ACB's.
# The donor image ships sandbox-shim, which the container runtime's exec uses. Keep its tag == the SDK the trial used.
ARG SANDBOX_TOOLS_IMAGE=docker.io/cloudflare/sandbox:1.0.3
FROM ${SANDBOX_TOOLS_IMAGE} AS sandbox-tools

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates git \
  && rm -rf /var/lib/apt/lists/*
# Postinstall copies native binaries: do not skip scripts.
RUN npm install -g @anthropic-ai/claude-code@2.1.353 @openai/codex@0.179.0
COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
WORKDIR /workspace
CMD ["sleep", "infinity"]
