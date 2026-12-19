import { FAQ } from "../faq";

/** The home page's faq section. Converted from the page's design (page.tsx). */
export function Faq() {
  return (
    <section id="faq" className="section faq" data-flow="center" data-bg="background" aria-labelledby="faq-title">
      <div className="wrap">
        <div className="head" data-reveal>
          <h2 id="faq-title">
            {"Questions before you "}
            <span className="accent">start</span>
          </h2>
        </div>
        <div className="faq-card">
          {FAQ.map(({ question, answer }, index) => (
            <details key={question} className="faq-item" name="faq" open={index === 0}>
              <summary className="faq-q">
                <span className="faq-qt">{question}</span>
                <span className="faq-sign">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </span>
              </summary>
              <p className="faq-a">
                {answer}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
