# Use an official Node.js runtime as a parent image
FROM node:20-alpine

# Set the working directory
WORKDIR /app

# Copy package.json and package-lock.json (if available)
COPY package*.json ./

# Install build dependencies for better-sqlite3
RUN apk add --no-cache python3 make g++

# Install production dependencies
# We use npm install since it's a simple project, but npm ci is better for production if a lockfile exists
RUN npm install

# Copy the rest of the application
COPY . .

# Expose the port the app runs on
EXPOSE 8080

# Switch to a non-root user for security
USER node

# Run the application
CMD ["npm", "run", "dev"]
