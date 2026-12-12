FROM ubuntu:26.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      git cmake g++ make ninja-build \
      python3 python3-pip python3-venv \
      ca-certificates curl jq \
      libomp-dev libstdc++-14-dev \
      rustc cargo pkg-config \
      zstd p7zip-full unzip ccache \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

CMD ["bash"]
