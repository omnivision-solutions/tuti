/** The home page's promise strip section. Converted from the page's design (page.tsx). */
export function PromiseStrip() {
  return (
    <section id="promise-strip" className="promise-strip" data-flow="grid" data-bg="background">
      <div className="wrap">
        <ul className="promise-strip-bar">
          <li className="promise-strip-item">
            <span className="promise-strip-dot">
              <i className="promise-strip-ic">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <path d="M16 3.128a4 4 0 0 1 0 7.744" />
                  <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                  <circle cx="9" cy="7" r="4" />
                </svg>
              </i>
            </span>
            <span>
              <span className="promise-strip-half">No seat</span>
              {" "}
              <span className="promise-strip-half">pricing</span>
            </span>
          </li>
          {" "}
          <li className="promise-strip-item">
            <span className="promise-strip-dot">
              <i className="promise-strip-ic">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
                  <path d="m16 9-5.5 5.5L8 12" />
                </svg>
              </i>
            </span>
            <span>
              <span className="promise-strip-half">No pay per</span>
              {" "}
              <span className="promise-strip-half">resolution</span>
            </span>
          </li>
          {" "}
          <li className="promise-strip-item">
            <span className="promise-strip-dot">
              <i className="promise-strip-ic">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m18 16 4-4-4-4" />
                  <path d="m6 8-4 4 4 4" />
                  <path d="m14.5 4-5 16" />
                </svg>
              </i>
            </span>
            <span>
              <span className="promise-strip-half">Open source,</span>
              {" "}
              <span className="promise-strip-half">free to self-host</span>
            </span>
          </li>
          {" "}
          <li className="promise-strip-item">
            <span className="promise-strip-dot">
              <i className="promise-strip-ic">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M12 6v6l4 2" />
                </svg>
              </i>
            </span>
            <span>
              <span className="promise-strip-half">Waits for approval</span>
              {" "}
              <span className="promise-strip-half">when it isn&apos;t sure</span>
            </span>
          </li>
          {" "}
          <li className="promise-strip-item">
            <span className="promise-strip-dot">
              <i className="promise-strip-ic">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z" />
                  <path d="M21 16v2a4 4 0 0 1-4 4h-5" />
                </svg>
              </i>
            </span>
            <span>
              <span className="promise-strip-half">A person can</span>
              {" "}
              <span className="promise-strip-half">always step in</span>
            </span>
          </li>
        </ul>
      </div>
    </section>
  );
}
