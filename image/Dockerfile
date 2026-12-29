# The simulation image for one runtime: the common core (valgrind, the clock,
# the worker and the scripts that run it) and the runtime's adapter, the
# directory under runtimes/ that RUNTIME names, which installs it and says how
# to run a module on it, natively and simulated.
ARG VALGRIND_CODSPEED_VERSION=3.26.0-0codspeed14

# The clock, and mark.so, which turns the worker's marker lines into
# valgrind's client requests, from the headers of the valgrind the image runs.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS clock

ARG VALGRIND_CODSPEED_VERSION
RUN apt-get update \
  && apt-get install -y --no-install-recommends gcc libc6-dev ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL -o /tmp/valgrind.deb "https://github.com/CodSpeedHQ/valgrind-codspeed/releases/download/${VALGRIND_CODSPEED_VERSION}/valgrind_${VALGRIND_CODSPEED_VERSION}_ubuntu-24.04_$(dpkg --print-architecture).deb" \
  && dpkg-deb -x /tmp/valgrind.deb /tmp/valgrind \
  && rm /tmp/valgrind.deb
COPY clock.c mark.c /tmp/
RUN gcc -O2 -shared -fPIC -Wall -Wextra -Werror -o /tmp/clock.so /tmp/clock.c \
  && gcc -O2 -shared -fPIC -Wall -Wextra -Werror -I/tmp/valgrind/usr/include -o /tmp/mark.so /tmp/mark.c -ldl

# The worker's dependencies, installed with a Node of their own, whatever the
# runtime: @codspeed/core's addon, which marks the measured run on Bun, whose
# writes mark.so doesn't see; esbuild, which bundles the worker for a runtime
# that loads a bundle, with this Node, which the image keeps for that.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS worker

ARG INSTALL_NODE_VERSION=24.20.0
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
  && curl -fsSL "https://nodejs.org/dist/v${INSTALL_NODE_VERSION}/node-v${INSTALL_NODE_VERSION}-linux-${arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
WORKDIR /opt/simulated-benchmarks
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# What an adapter builds from source, where it has a build.sh, with tools
# the image itself can't install, as it holds glibc at the version its debug
# symbols match: into /out, which install.sh finds in runtime/build.
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS runtime-build

ARG RUNTIME
ARG RUNTIME_VERSION
COPY runtimes/${RUNTIME}/ /tmp/runtime/
RUN mkdir /out && if [ -x /tmp/runtime/build.sh ]; then /tmp/runtime/build.sh "$RUNTIME_VERSION" /out; fi

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

ARG VALGRIND_CODSPEED_VERSION
ARG RUNTIME
ARG RUNTIME_VERSION

RUN test -n "$RUNTIME" && test -n "$RUNTIME_VERSION" \
  && apt-mark hold libc6 libstdc++6 libgcc-s1 \
  && apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl xz-utils unzip \
  && arch="$(dpkg --print-architecture)" \
  && curl -fsSL -o /tmp/valgrind.deb "https://github.com/CodSpeedHQ/valgrind-codspeed/releases/download/${VALGRIND_CODSPEED_VERSION}/valgrind_${VALGRIND_CODSPEED_VERSION}_ubuntu-24.04_${arch}.deb" \
  && curl -fsSL -o /tmp/libc6-dbg.deb "https://launchpad.net/ubuntu/+archive/primary/+files/libc6-dbg_$(dpkg-query --show --showformat='${Version}' libc6)_${arch}.deb" \
  && curl -fsSL -o /tmp/libatomic1.deb "https://launchpad.net/ubuntu/+archive/primary/+files/libatomic1_$(dpkg-query --show --showformat='${Version}' gcc-14-base)_${arch}.deb" \
  && apt-get install -y --no-install-recommends /tmp/libc6-dbg.deb /tmp/libatomic1.deb /tmp/valgrind.deb \
  && rm -rf /var/lib/apt/lists/* /tmp/libc6-dbg.deb /tmp/libatomic1.deb /tmp/valgrind.deb

ENV VALGRIND_CODSPEED_VERSION=${VALGRIND_CODSPEED_VERSION} HOME=/tmp

WORKDIR /opt/simulated-benchmarks
COPY runtimes/v8-flags ./
COPY runtimes/${RUNTIME}/ runtime/
COPY --from=runtime-build /out runtime/build/
RUN runtime/install.sh "$RUNTIME_VERSION"
COPY --from=worker /opt/simulated-benchmarks/node_modules node_modules/
COPY --from=worker /usr/local/bin/node bundler/node
COPY package.json worker.mjs bundle.mjs ./
COPY --from=clock /tmp/clock.so /tmp/mark.so ./
COPY simulate.sh /usr/local/bin/simulate
COPY run-worker.sh /usr/local/bin/run-worker
COPY describe.sh /usr/local/bin/describe
COPY bundle.sh /usr/local/bin/bundle
WORKDIR /
