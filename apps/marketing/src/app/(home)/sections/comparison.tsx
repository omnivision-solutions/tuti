/** The home page's comparison section. Converted from the page's design (page.tsx). */
export function Comparison() {
  return (
    <section id="comparison" className="section comparison" data-flow="grid" data-bg="background">
      <div className="wrap">
        <div className="head" data-reveal>
          <h2 id="comparison-title">
            {"The week after a "}
            <span className="accent">release.</span>
          </h2>
        </div>
        <table className="comparison-table" role="table" aria-labelledby="comparison-title">
          <colgroup>
            <col className="comparison-c-name" />
            <col className="comparison-c-with" />
            <col />
          </colgroup>
          <thead role="rowgroup">
            <tr role="row">
              <td role="cell" />
              <th scope="col" role="columnheader" className="comparison-with">
                <span className="comparison-head-with">
                  <svg className="comparison-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                    <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" stroke="#1c2119" strokeWidth="1.6" strokeLinejoin="round" />
                    <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#1c2119" />
                    <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
                    <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
                  </svg>
                  With Tuti
                </span>
              </th>
              <th scope="col" role="columnheader" className="comparison-without">Without</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            <tr role="row">
              <th scope="row" role="rowheader">
                <span className="comparison-name">
                  <span className="comparison-tile">
                    <i className="comparison-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 5v16" />
                        <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                      </svg>
                    </i>
                  </span>
                  The help articles
                </span>
              </th>
              <td role="cell" className="comparison-with" data-label="With Tuti">
                <p className="comparison-with-text">
                  <span className="comparison-line">The ones the release touched are rewritten.</span>
                  {" "}
                  <span className="comparison-line">
                    {"The sure ones are "}
                    <span className="comparison-nw">auto-published</span>
                    , the rest are drafted for your approval.
                  </span>
                </p>
              </td>
              <td role="cell" className="comparison-without" data-label="Without">
                <p className="comparison-without-text">Someone has to remember which ones changed</p>
              </td>
            </tr>
            <tr role="row">
              <th scope="row" role="rowheader">
                <span className="comparison-name">
                  <span className="comparison-tile">
                    <i className="comparison-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                        <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
                      </svg>
                    </i>
                  </span>
                  The AI answers
                </span>
              </th>
              <td role="cell" className="comparison-with" data-label="With Tuti">
                <p className="comparison-with-text">Read the articles as they are today</p>
              </td>
              <td role="cell" className="comparison-without" data-label="Without">
                <p className="comparison-without-text">Repeat whatever is out of date</p>
              </td>
            </tr>
            <tr role="row">
              <th scope="row" role="rowheader">
                <span className="comparison-name">
                  <span className="comparison-tile">
                    <i className="comparison-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                        <path d="M9 18h6" />
                        <path d="M10 22h4" />
                      </svg>
                    </i>
                  </span>
                  The feature request
                </span>
              </th>
              <td role="cell" className="comparison-with" data-label="With Tuti">
                <p className="comparison-with-text">The people who voted get an email</p>
              </td>
              <td role="cell" className="comparison-without" data-label="Without">
                <p className="comparison-without-text">It sits in an inbox, and nobody circles back</p>
              </td>
            </tr>
            <tr role="row">
              <th scope="row" role="rowheader">
                <span className="comparison-name">
                  <span className="comparison-tile">
                    <i className="comparison-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
                        <path d="M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" />
                        <path d="M8 6v8" />
                      </svg>
                    </i>
                  </span>
                  The changelog
                </span>
              </th>
              <td role="cell" className="comparison-with" data-label="With Tuti">
                <p className="comparison-with-text">Drafted from your merges</p>
              </td>
              <td role="cell" className="comparison-without" data-label="Without">
                <p className="comparison-without-text">Written when someone finds the time</p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
