// The look of the OAuth consent page (GET /oauth/authorize): the same card as
// Cloudgrid's other sign-in pages, light by default and dark under
// prefers-color-scheme.
//
// Copied, because this repo cannot import the monorepo, from cloudgrid-io/cloudgrid:
//   - TOKEN_BLOCK and CLOUDGRID_WORDMARK_SVG: packages/shared/src/interstitial-tokens.generated.ts,
//     generated there from @cloudgrid-io/ui@0.88.0 (the design-system tokens and the
//     wordmark from the library's blocks/logo.js).
//   - The base rules: TEMPLATE_STYLE in packages/shared/src/interstitial-template.ts.
//   - The card, the dark values and the two-button choices: PAGE_STYLE in
//     packages/api/src/services/device-confirm.ts (the CLI approve page).
// Only the rules this page uses are kept. To adopt a design-system change, copy
// the new values from those files and update the version above.

/** The @cloudgrid-io/ui version these values came from. */
export const TOKEN_SOURCE_VERSION = "0.88.0";

/** The design system's light values. */
export const TOKEN_BLOCK = `
  --ink: #222222; /* --cg-text-primary — headings and body text */
  --gray: #595959; /* --cg-text-secondary — secondary prose */
  --faint: #858585; /* --cg-text-muted — tertiary text, the grid mark, rules */
  --line: #e3e3e3; /* --cg-border-control — hairlines and card borders */
  --page: #f1f1f6; /* --cg-surface-page — the page ground */
  --card: #ffffff; /* --cg-surface-card — the card fill */
  --accent: #5a47f0; /* --cg-primary — the primary CTA fill */
  --accent-press: #4b39db; /* --cg-primary-press — CTA pressed state */
  --on-accent: #ffffff; /* --cg-text-on-primary — text ON the primary CTA */
  --radius: 10px; /* --cg-radius-sm — CTA and control radius */
  --radius-card: 12px; /* --cg-radius-md — card radius */
  --weight-medium: 500; /* --cg-weight-medium — CTA and heading weight */
  --weight-bold: 600; /* --cg-weight-bold — card headline weight */
  --font: 'Space Grotesk Variable', 'Space Grotesk', 'Manrope Variable', 'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; /* --cg-font-body — the body family STACK — no webfont is loaded, see the header */
  --heading: 22px; /* --cg-heading-lg — the interstitial title */
  --heading-sm: 17px; /* --cg-heading-sm — the eyebrow / secondary heading */
  --heading-line: 1.2; /* --cg-heading-line — title line-height */
  --font-display: 'Tanker', 'Manrope Variable', 'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; /* --cg-font-display — the display face — available, not used by default */
  --weight-display: 400; /* --cg-weight-display — display-face weight */
  --label-size: 15px; /* --cg-label-size — button and label text */
  --logo: #5a47f0; /* --cg-text-accent — the wordmark — its sanctioned light-surface colourway */
`;

/** The Cloudgrid wordmark. `currentColor`, so it takes --logo from its container. */
export const CLOUDGRID_WORDMARK_SVG =
  "<svg class=\"wordmark\" viewBox=\"0 0 300 71\" fill=\"none\" role=\"img\" aria-label=\"Cloudgrid\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M248.047 16.732H257.688V54.2679H248.047V16.732ZM252.868 0C256.057 0 258.726 2.5172 258.726 5.70072C258.726 8.95828 256.131 11.4014 252.868 11.4014C249.605 11.4014 247.009 8.95828 247.009 5.70072C247.009 2.5172 249.605 0 252.868 0Z\" fill=\"currentColor\"/><path d=\"M244.625 16.3623V25.9869C241.585 25.9869 239.063 26.7273 237.135 28.208C235.281 29.6887 234.243 31.9838 234.094 35.1673V54.2684H224.453V16.7325H232.759L233.649 22.7293C235.059 18.9535 238.692 16.3623 244.625 16.3623Z\" fill=\"currentColor\"/><path d=\"M198.628 24.9503C193.362 24.9503 189.654 28.9482 189.654 34.9451C189.654 40.9419 193.51 44.9398 198.628 44.9398C201.149 44.9398 203.374 44.0514 205.228 42.3486C207.082 40.5717 208.046 38.2026 208.12 35.2412V34.797C208.12 31.7615 207.156 29.3924 205.228 27.6156C203.374 25.8387 201.149 24.9503 198.628 24.9503ZM196.625 15.918C201.891 15.918 205.895 17.8429 208.565 21.7668L209.233 16.7324H217.613V53.3799C217.613 58.6364 215.833 62.8564 212.348 66.1139C208.862 69.3715 204.264 71.0003 198.702 71.0003C188.616 71.0003 181.274 66.188 180.31 56.4893H189.728C190.544 60.3392 193.51 62.2641 198.702 62.2641C204.561 62.2641 207.898 58.8585 207.898 53.602V49.0858C205.895 51.9732 201.742 54.0462 196.625 54.0462C191.731 54.0462 187.652 52.2693 184.463 48.7156C181.274 45.0879 179.716 40.4977 179.716 34.9451C179.716 29.3924 181.274 24.8022 184.463 21.2485C187.652 17.6948 191.656 15.918 196.625 15.918Z\" fill=\"currentColor\"/><path d=\"M18.8371 15.918C28.0332 15.918 34.7819 20.8043 36.191 29.9847H26.8466C25.7342 26.6531 22.8419 24.6541 19.0596 24.6541C16.4639 24.6541 14.2391 25.6906 12.5334 27.7636C10.8276 29.7626 9.93769 32.3538 9.93769 35.5373C9.93769 41.7563 13.8683 46.2725 19.2821 46.2725C23.0643 46.2725 26.0308 44.0514 26.9208 41.016H36.3393C34.5594 50.1223 27.8107 55.0827 18.8371 55.0827C13.275 55.0827 8.7511 53.3058 5.26549 49.6781C1.77988 46.0504 0 41.3121 0 35.5373C0 29.8366 1.77988 25.1724 5.26549 21.4706C8.82526 17.7689 13.3491 15.918 18.8371 15.918Z\" fill=\"currentColor\"/><path d=\"M40.3174 0.291016C42.9388 0.373933 48.0589 1.63074 49.958 6.14355V54.2676H40.3174V0.291016Z\" fill=\"currentColor\"/><path d=\"M166.282 0.296875C169.013 0.433575 174.118 1.79168 175.869 6.45312L175.924 6.31055V54.2676H167.617L166.876 49.2334C164.206 53.1572 160.201 55.082 154.936 55.082C149.967 55.0819 145.814 53.2308 142.477 49.4551C139.139 45.6794 137.508 41.0153 137.508 35.4629C137.508 29.9103 139.139 25.3197 142.477 21.5439C145.814 17.7682 149.967 15.9171 155.01 15.917C160.053 15.917 163.835 17.5462 166.282 20.8037V0.296875ZM156.938 24.9492C151.599 24.9492 147.445 29.2439 147.445 35.4629C147.445 41.7557 151.525 46.0498 156.938 46.0498C159.534 46.0498 161.759 45.1614 163.613 43.3105C165.467 41.4597 166.431 38.868 166.431 35.6846V35.2402C166.356 32.0569 165.393 29.6135 163.539 27.7627C161.685 25.9119 159.46 24.9493 156.938 24.9492Z\" fill=\"currentColor\"/><path d=\"M290.975 0.28418C293.179 0.284291 297.607 1.19024 300 4.5459V54.2686H291.694L290.952 49.2344C288.282 53.1581 284.277 55.083 279.012 55.083C274.043 55.0829 269.89 53.2317 266.553 49.4561C263.216 45.6804 261.584 41.0163 261.584 35.4639C261.584 29.9113 263.216 25.3207 266.553 21.5449C269.89 17.7692 274.043 15.9181 279.086 15.918C284.129 15.918 287.912 17.5471 290.359 20.8047V0.222656H290.939L290.975 0.28418ZM281.015 24.9502C275.675 24.9502 271.521 29.2449 271.521 35.4639C271.522 41.7567 275.601 46.0508 281.015 46.0508C283.61 46.0508 285.835 45.1624 287.689 43.3115C289.543 41.4606 290.507 38.869 290.507 35.6855V35.2412C290.433 32.0578 289.469 29.6145 287.615 27.7637C285.761 25.9128 283.536 24.9502 281.015 24.9502Z\" fill=\"currentColor\"/><path d=\"M97.3374 37.7892V16.9668H106.608V37.7892C106.608 42.4744 110.412 46.2725 115.105 46.2725C119.799 46.2725 123.603 42.4744 123.603 37.7892V16.9668H132.873V37.7892C132.873 47.5855 124.918 55.5269 115.105 55.5269C105.292 55.5269 97.3374 47.5855 97.3374 37.7892Z\" fill=\"currentColor\"/><path d=\"M73.507 15.918C79.2174 15.918 83.9637 17.7685 87.6718 21.3962C91.4541 25.0239 93.3088 29.6883 93.3088 35.4631C93.3088 41.2378 91.454 45.9761 87.6718 49.6038C85.0356 52.1829 81.8742 53.8602 78.215 54.6154C77.054 54.855 76.0252 53.9204 76.0252 52.7349V47.5482C76.0252 46.6336 76.6575 45.8569 77.493 45.4848C81.0368 43.9067 83.2962 40.1577 83.2962 35.4872C83.2962 34.0556 83.0947 32.7167 82.7167 31.5015C82.5932 31.1043 82.2168 30.8479 81.8008 30.8479H80.8927V27.1501C80.8923 25.785 79.7842 24.6784 78.4167 24.6783C77.0492 24.6783 75.941 25.785 75.9407 27.1501V30.8479H71.3901V27.1501C71.3897 25.785 70.2801 24.6783 68.9126 24.6783C67.5454 24.6787 66.4369 25.7852 66.4366 27.1501V30.8479H65.2899C64.88 30.8479 64.5075 31.0968 64.381 31.4867C63.9866 32.7028 63.7916 34.0384 63.7916 35.4872C63.7916 38.5967 64.6821 41.188 66.5362 43.261C67.4434 44.239 68.4572 44.9856 69.5949 45.4935C70.4337 45.868 71.0717 46.6457 71.0717 47.5643V52.7493C71.0717 53.9323 70.0469 54.8663 68.8877 54.6302C65.2186 53.8826 62.07 52.2003 59.416 49.6038C55.708 45.9761 53.8545 41.2377 53.8545 35.4631C53.8545 29.6884 55.708 25.0239 59.416 21.3962C63.1241 17.7685 67.7966 15.918 73.507 15.918Z\" fill=\"currentColor\"/></svg>";

/*
  The stylesheet. Base rules from TEMPLATE_STYLE, the card and the dark values
  from PAGE_STYLE, then this page's own: the list of what the tool can do, the
  signed-in line, and the status line. Inline, so the page fetches nothing.
*/
export const CONSENT_PAGE_STYLE = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0}
  :root{${TOKEN_BLOCK}}
  :root{--focus:#5a47f0;color-scheme:light dark}
  @media (prefers-color-scheme:dark){:root{
    --page:#161616;--card:#222222;--ink:#ffffff;--gray:rgba(255,255,255,.78);
    --faint:rgba(255,255,255,.56);--line:rgba(255,255,255,.16);--logo:#ffffff;--focus:#b6de68}}
  body{
    background:var(--page);color:var(--ink);font-family:var(--font);
    -webkit-font-smoothing:antialiased;min-height:100vh;
    display:flex;align-items:center;justify-content:center;padding:16px;
  }
  main{max-width:24rem;width:100%;text-align:center}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;
    padding:2.25rem 1.5rem 1.75rem;box-shadow:0 4px 16px rgba(34,34,34,.04)}
  .wordmark{display:block;height:24px;width:auto;margin:0 auto 1.75rem;color:var(--logo)}
  h1{font-size:var(--heading);line-height:var(--heading-line);font-weight:var(--weight-bold);
    color:var(--ink);margin:0 0 .5rem;letter-spacing:-.01em}
  p.body{font-size:1rem;line-height:1.55;color:var(--gray);margin:0 auto;max-width:22rem}
  .who{color:var(--ink);font-weight:var(--weight-medium);overflow-wrap:anywhere}
  ul.can{list-style:none;padding:0;margin:1.1rem 0 0;text-align:left;font-size:.9375rem;
    color:var(--gray);border-top:1px solid var(--line)}
  ul.can li{display:flex;gap:.6rem;padding:.55rem 0;border-bottom:1px solid var(--line)}
  ul.can li::before{content:"\\2713";color:var(--accent);font-weight:var(--weight-bold)}
  .acct{display:flex;justify-content:space-between;gap:.5rem;flex-wrap:wrap;margin-top:1rem;
    font-size:.875rem;color:var(--gray);text-align:left}
  .acct a{color:var(--gray);text-decoration:underline;text-underline-offset:2px}
  .choices{display:flex;flex-direction:column;gap:.625rem;margin-top:1.75rem}
  .choices form{margin:0}
  a.btn,button.btn{
    display:block;width:100%;background:var(--accent);color:var(--on-accent);
    border:0;font-family:inherit;cursor:pointer;text-align:center;
    text-decoration:none;font-weight:var(--weight-medium);font-size:var(--label-size);
    line-height:1;padding:.9rem 1.35rem;border-radius:var(--radius);
  }
  a.btn:hover,button.btn:hover{background:var(--accent-press)}
  button.btn.deny{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
  button.btn.deny:hover{background:var(--page)}
  a:focus-visible,button.btn:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
  .foot{margin:1.25rem 0 0;font-size:.8125rem;line-height:1.5;color:var(--faint)}
  .status{margin:1rem 0 0;font-size:.875rem;color:var(--gray)}
  [hidden]{display:none !important}
`;
