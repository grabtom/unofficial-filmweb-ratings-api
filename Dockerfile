FROM node:22-alpine
WORKDIR /app
COPY package.json rating.mjs server.mjs ./
USER node
EXPOSE 3233
CMD ["node", "server.mjs"]
