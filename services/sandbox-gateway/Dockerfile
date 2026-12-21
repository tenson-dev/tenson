FROM docker:29-cli AS cli
FROM node:24-alpine
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /gateway
RUN mkdir /jobs && chown node:node /jobs
ENV TMPDIR=/jobs
COPY main.ts gateway.ts docker.ts protocol.ts ./
# Compose supplies the host socket group as a supplementary group.
USER node
EXPOSE 8090
CMD ["node", "main.ts"]
