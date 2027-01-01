// The I is the camera aperture. Keep its centre at (478, 125).
const a =
  "M0 520 124 270H276L400 520H257L244 483H153L140 520ZM173 425H224L199 350Z";
const letters = [
  "M0 0H196C310 0 381 37 381 125S310 250 196 250H0ZM135 76V174H184C225 174 244 157 244 125S225 76 184 76Z",
  "M398 0H558V250H398Z",
  "M575 0H848Q986 0 986 77Q986 123 926 139Q975 145 983 196L994 250H850Q845 243 842 219Q838 174 796 174H714V250H575ZM714 70V111H810Q846 111 846 90Q846 70 810 70Z",
  a,
  "M294 270H451L500 350L549 270H706L569 435V520H431V435Z",
  "M600 520 724 270H876L1000 520H857L844 483H753L740 520ZM773 425H824L799 350Z",
];

export function TitleFrame() {
  return (
    <div className="cinema">
      <div className="panorama">
        <img
          className="skyline"
          src="/dubai-reflection.jpg"
          width={6000}
          height={4000}
          alt=""
          fetchPriority="high"
        />
      </div>
      <svg
        className="title-frame"
        viewBox="0 0 1000 520"
        preserveAspectRatio="none"
      >
        {/* Light mode fills the surround with dunes. journey.tsx sizes the image. */}
        <pattern
          id="dunes"
          patternUnits="userSpaceOnUse"
          x="-1200"
          y="-1200"
          width="3400"
          height="3000"
        >
          <rect width="3400" height="3000" fill="var(--ground)" />
          <image preserveAspectRatio="none" />
        </pattern>
        <g fillRule="evenodd">
          <path
            className="surround"
            fill="var(--ground)"
            d={"M-1200 -1200H2200V1800H-1200Z " + letters.join(" ")}
          />
          <path className="ink" fill="var(--blue)" d={letters.join(" ")} />
        </g>
      </svg>
    </div>
  );
}
