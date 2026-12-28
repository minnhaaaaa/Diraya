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
].join(" ");

export function TitleFrame() {
  return (
    <div className="cinema">
      <div className="ridge" />
      <svg
        className="title-frame"
        viewBox="0 0 1000 520"
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="twilight" x1="0" y1="0" x2=".85" y2="1">
            <stop stopColor="#0064f3" />
            <stop offset=".5" stopColor="#1688ff" />
            <stop offset="1" stopColor="#60b7ff" />
          </linearGradient>
        </defs>
        <g fillRule="evenodd">
          <path fill="#101012" d={"M-1200 -1200H2200V1800H-1200Z " + letters} />
          <path className="ink" fill="url(#twilight)" d={letters} />
        </g>
      </svg>
    </div>
  );
}
