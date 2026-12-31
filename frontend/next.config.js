const path = require("path");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: path.join(__dirname),
  async redirects() {
    if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") return [];
    // Une redirection relative conserve l’origine publique derrière Caddy et en essai local.
    return [
      "/login", "/onboarding/:path*", "/forgot-password", "/reset-password", "/verify-email",
      "/devenir-allie", "/formulaire-allie/:path*", "/formulaire-allie-repit", "/admin/:path*",
      "/dev/:path*", "/billing/:path*", "/me/ally-candidature", "/me/formation", "/infolettre/:path*"
    ].map(source => ({ source, destination: "/", permanent: false }));
  },
};

module.exports = nextConfig;
