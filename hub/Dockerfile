FROM node:24-alpine
WORKDIR /srv/quota
RUN mkdir /data && chown node:node /data && chmod 0700 /data
COPY --chown=node:node *.mjs package.json hermes*.zip ./
ENV HUB_DATA_DIR=/data HOST=0.0.0.0 PORT=8787
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
