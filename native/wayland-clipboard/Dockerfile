FROM ubuntu:20.04
ARG TARGETARCH

# Why: a single third-party mirror can be unreachable; try official Ubuntu first, then verified focal mirrors with bounded timeouts and clean package lists between attempts.
RUN set -eu; \
    if [ "${TARGETARCH:-}" = "arm64" ]; then \
      mirrors='http://ports.ubuntu.com/ubuntu-ports|http://ports.ubuntu.com/ubuntu-ports http://mirrors.mit.edu/ubuntu-ports|http://mirrors.mit.edu/ubuntu-ports http://mirrors.ocf.berkeley.edu/ubuntu-ports|http://mirrors.ocf.berkeley.edu/ubuntu-ports'; \
      cross='gcc-x86-64-linux-gnu libc6-dev-amd64-cross'; \
    else \
      mirrors='http://archive.ubuntu.com/ubuntu|http://security.ubuntu.com/ubuntu http://mirrors.mit.edu/ubuntu|http://mirrors.mit.edu/ubuntu http://mirrors.edge.kernel.org/ubuntu|http://mirrors.edge.kernel.org/ubuntu'; \
      cross='gcc-aarch64-linux-gnu libc6-dev-arm64-cross'; \
    fi; \
    cp /etc/apt/sources.list /tmp/apt-sources.list.orig; \
    installed=0; \
    for entry in $mirrors; do \
      archive="${entry%%|*}"; \
      security="${entry#*|}"; \
      for retry in 1 2; do \
        printf 'deb %s focal main restricted universe multiverse\ndeb %s focal-updates main restricted universe multiverse\ndeb %s focal-backports main restricted universe multiverse\ndeb %s focal-security main restricted universe multiverse\n' \
          "$archive" "$archive" "$archive" "$security" > /etc/apt/sources.list; \
        rm -rf /var/lib/apt/lists/*; \
        if apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o Acquire::Languages=none update \
          && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 install -y --no-install-recommends \
            build-essential libwayland-dev python3 libgtk-3-0 xvfb xclip $cross; then \
          installed=1; \
          break 2; \
        fi; \
        rm -rf /var/lib/apt/lists/*; \
      done; \
    done; \
    if [ "$installed" -ne 1 ]; then \
      echo 'ERROR: package installation failed from every configured Ubuntu mirror.' >&2; \
      exit 1; \
    fi; \
    cp /tmp/apt-sources.list.orig /etc/apt/sources.list; \
    rm -f /tmp/apt-sources.list.orig; \
    rm -rf /var/lib/apt/lists/*
