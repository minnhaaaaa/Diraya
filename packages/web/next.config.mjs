export default {
  devIndicators: false,
  async headers() {
    return [{
      source: "/setup/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Cache-Control", value: "private, no-store" },
      ],
    }];
  },
};
