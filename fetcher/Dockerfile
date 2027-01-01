# syntax=docker/dockerfile:1

# Fetches receipts from the household's store accounts (ADR-0028). Debian rather than Alpine for its
# Chromium and noVNC packages; Node 22.18 or newer runs the TypeScript sources as they are.
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium xvfb x11vnc novnc websockify openbox \
    fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# No offer to save the shop passwords in the profile.
RUN mkdir -p /etc/chromium/policies/managed \
  && echo '{"PasswordManagerEnabled":false}' > /etc/chromium/policies/managed/fetcher.json
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
RUN mkdir -p /data /tmp/.X11-unix && chown node:node /data && chmod 1777 /tmp/.X11-unix
ENV TZ=Europe/Oslo \
    HOME=/tmp
USER node
EXPOSE 6080
CMD ["node", "src/main.ts"]
