# syntax=docker/dockerfile:1
ARG CONSOLE_BASE_IMAGE=debian:13-slim
FROM ${CONSOLE_BASE_IMAGE} AS node

ARG NODEJS_VERSION=22.23.5-1nodesource1
COPY containers/install-signed-package.sh /usr/local/sbin/install-signed-package
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN install-signed-package https://deb.nodesource.com/node_22.x nodistro \
      https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
      6F71F525282841EEDAF851B42F59B5F99B1BE0B4 "nodejs=$NODEJS_VERSION"
WORKDIR /work

FROM node AS package
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential debhelper fakeroot git nginx python3 \
    && rm -rf /var/lib/apt/lists/*

FROM node AS chromium-runtime
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*

FROM chromium-runtime AS chrome
RUN install-signed-package https://dl.google.com/linux/chrome/deb/ stable \
      https://dl.google.com/linux/linux_signing_key.pub \
      EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796 google-chrome-stable

FROM chromium-runtime AS edge
RUN install-signed-package https://packages.microsoft.com/repos/edge/ stable \
      https://packages.microsoft.com/keys/microsoft.asc \
      BC528686B50D79E339D3721CEB3E94ADBE1229CF microsoft-edge-stable

FROM node AS firefox
RUN apt-get update && apt-get install -y --no-install-recommends firefox-esr \
    && rm -rf /var/lib/apt/lists/*
RUN curl --proto '=https' -fsSL \
      https://github.com/mozilla/geckodriver/releases/download/v0.37.1/geckodriver-v0.37.1-linux64.tar.gz \
      -o /tmp/geckodriver.tar.gz \
    && echo 'e815130ea95983e162ae91843b48d3a3ce991735635fce83a647afde21e09f7e  /tmp/geckodriver.tar.gz' \
      | sha256sum -c - \
    && tar -xzf /tmp/geckodriver.tar.gz -C /usr/local/bin geckodriver \
    && rm /tmp/geckodriver.tar.gz
