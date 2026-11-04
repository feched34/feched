FROM node:22-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci

# Copy source code
COPY . .

# Build the application
RUN npm run build

ENV NODE_ENV=production

# Expose port
EXPOSE 5050

# Start the application
CMD ["npm", "start"]
