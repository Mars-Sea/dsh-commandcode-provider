/**
 * Stylesheet for the Command Code settings page — and the Models-page provider
 * card, which shares its `cc-` classes.
 *
 * Returned as a string, not injected here, so importing this module has no DOM
 * side effect: `./index.ts` installs it once under {@link PAGE_CSS_ID}.
 *
 * Variant A (native DSH alignment): controls come directly from
 * `@deepseek-ai/dsh-client-ui-primitives` (`Button`, `Switch`, `Tag`,
 * `StateDot`, `SegmentedControl`, `Input`, `Menu`, `Modal`, `Toast`, product
 * icons), so this sheet owns only layout, concentric surfaces
 * (`R20` entity cards with `12px` inset → `R10` quota surface; `R14` override
 * entries with `4px` inset → `R10` inputs), and tactile micro-interactions
 * (`--cc-ease-out: cubic-bezier(.23,1,.32,1)`). Every selector is scoped under
 * a `cc-` class (issue #48).
 *
 * @module dsh-commandcode-provider/client/page-styles
 */

export const PAGE_CSS_ID = '@mars-sea/dsh-commandcode-provider/CommandCodeSettingsPage.module.css'

export const PAGE_CSS = `
/* The host's .options column has 24px bottom padding and renders exactly
 * one active section. The negative section margin plus the footer's negative
 * sticky offset is the measured recipe that lands the bar on the panel edge;
 * padding on this section does NOT move a sticky box past the scrollport. */
.cc-section{max-width:720px;margin-bottom:-24px;color:var(--dsw-alias-label-primary);flex-direction:column;gap:14px;display:flex;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;--cc-ease-out:cubic-bezier(.23,1,.32,1)}
.cc-header{padding-top:2px;display:flex}
.cc-titleRow{flex:1;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;display:flex}
.cc-pluginActions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.cc-title{margin:0;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px;letter-spacing:-.01em}
.cc-versionLink{text-decoration:none;display:inline-flex}
.cc-spacer{flex:1}
.cc-visuallyHidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
/* Native flat groups (aligned with PluginInventorySettingsTab & GeneralSection):
 * separated by a .5px border-l2 hairline, never wrapped in heavy outer cards.
 * The chevron hangs in its own gutter and the body is indented by exactly that
 * gutter (14px glyph + 8px gap), so the group title and every row under it
 * share one left edge instead of the body starting 22px to the left of it. */
.cc-group{flex-direction:column;gap:8px;display:flex}
.cc-group+.cc-group{border-top:.5px solid var(--dsw-alias-border-l2);padding-top:14px}
.cc-groupHead{align-items:center;gap:8px;min-height:28px;display:flex}
.cc-groupHeading{flex:1;min-width:0;margin:0;font:inherit;display:flex}
.cc-disclosure{box-sizing:border-box;flex:1;align-items:center;gap:8px;min-width:0;min-height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;display:flex}
.cc-disclosure:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.cc-groupTitle{flex:none;margin:0;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px;white-space:nowrap}
.cc-groupSummary{min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:400;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.cc-foldChevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .16s var(--cc-ease-out),color .15s ease}
.cc-foldChevronClosed{transform:rotate(-90deg)}
.cc-chevronOpen{transform:rotate(180deg)}
/* Folding stays 0ms instant (frequent navigation); hidden keeps aria-controls mounted.
 * The body is a single vertical rhythm: every block carries its own 12px
 * padding, so adjacent blocks are always 24px apart — no stacked gaps. */
.cc-groupBody{flex-direction:column;padding-left:22px;display:flex}
.cc-groupBody[hidden]{display:none}
/* Rows inside a flat group (GeneralSection / WebSearchCard geometry).
 * No hairline between rows: a divider is reserved for separating top-level
 * groups, so rows are told apart by spacing alone. A row never wraps: the text
 * column absorbs the slack and the control keeps its place on the same line. */
.cc-rows{flex-direction:column;display:flex}
.cc-row{flex-wrap:nowrap;align-items:center;gap:24px;padding:12px 0;display:flex}
.cc-rowFlush{padding:0}
.cc-rowText{flex:1 1 auto;flex-direction:column;gap:2px;min-width:0;display:flex}
.cc-rowTitleLine{align-items:center;gap:4px;min-width:0;display:flex}
.cc-rowTitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}
.cc-helpButton{justify-content:center;align-items:center;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-xs,4px);background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;transition:transform .15s var(--cc-ease-out),background-color .15s ease,color .15s ease}
.cc-helpButton:active:not(:disabled){transform:scale(.95)}
.cc-helpButton:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.cc-rowDesc{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cc-rowDesc p{margin:0}
.cc-rowDesc p+p{margin-top:4px}
.cc-rowError{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
/* The override marker sits with the control it describes, so the row keeps a
 * single right edge instead of a badge floating mid-row. */
.cc-rowControl{flex:none;align-items:center;gap:8px;margin-left:auto;display:inline-flex}
.cc-overrideTag{align-items:center;gap:8px;margin-right:4px;display:inline-flex}
.cc-resetLink{padding:0;border:0;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:transform .15s var(--cc-ease-out),color .15s ease}
.cc-resetLink:active:not(:disabled){transform:scale(.95)}
.cc-resetLink:disabled{cursor:default;opacity:.4}
.cc-resetLink:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;border-radius:4px}
/* Press feedback added onto primitive Buttons & action controls. */
.cc-press{transition:transform .15s var(--cc-ease-out),background-color .15s ease,color .15s ease,border-color .15s ease}
.cc-press:active:not(:disabled){transform:scale(.97)}
.cc-dangerButton{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 50%,transparent)}
/* Switch primitive: keep 36x20 box untouched (issue #108), synchronize 160ms motion. */
.cc-rowControl>.cc-switch{transition:background-color .16s var(--cc-ease-out),transform .16s var(--cc-ease-out)}
.cc-rowControl>.cc-switch>span{transition:transform .16s var(--cc-ease-out)}
.cc-switch:active:not(:disabled){transform:scale(.95)}
/* Model multi-select trigger & Menu checklist rows. */
.cc-modelSelectAnchor{flex-direction:column;align-items:stretch;gap:6px;width:196px;display:inline-flex}
.cc-selector{box-sizing:border-box;justify-content:space-between;align-items:center;gap:8px;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;display:inline-flex;transition:transform .15s var(--cc-ease-out),border-color .15s ease}
.cc-selector:active:not(:disabled){transform:scale(.98)}
.cc-selector:disabled{cursor:default;opacity:.4}
.cc-selector:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.cc-selectorText{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.cc-selectorChevron{flex:none;color:var(--dsw-alias-label-tertiary)}
.cc-checkRow{align-items:center;gap:8px;min-width:0;display:inline-flex}
.cc-checkRow:hover{cursor:pointer}
.cc-check{box-sizing:border-box;appearance:none;flex-shrink:0;width:15px;height:15px;margin:0;border:1px solid var(--dsw-alias-border-l3);border-radius:4px;background:0 0;position:relative}
.cc-check:checked{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.cc-check:checked::after{content:'';position:absolute;top:2px;left:4.5px;width:3px;height:7px;border:solid var(--dsw-alias-label-primary-foreground,#fff);border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.cc-check[data-indeterminate='true']{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.cc-check[data-indeterminate='true']::after{content:'';position:absolute;top:6px;left:3px;width:7px;height:1.5px;background:var(--dsw-alias-label-primary-foreground,#fff);border:0;transform:none}
.cc-groupToggleRow{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-width:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.cc-groupToggleMain{display:inline-flex;align-items:center;gap:8px;min-width:0}
.cc-groupToggleMeta{display:inline-flex;align-items:center;gap:8px;margin-left:auto;flex-shrink:0;font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
.cc-batchAction{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.cc-checkName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The shared Menu draws its search clear control as a bare top-right X, which
 * reads like a dialog close button. The caller only passes clearLabel while a
 * query exists; show that localized label as text and drop the icon. */
.cc-modelMenu [data-search-field]>button{width:auto;padding:0 6px;font:inherit;font-size:12px;line-height:24px;white-space:nowrap}
.cc-modelMenu [data-search-field]>button>svg{display:none}
.cc-modelMenu [data-search-field]>button::after{content:attr(aria-label)}
/* Sub-blocks inside one group (2026-11-15 layout pass): the group body itself
 * stays flush, so a block that starts a new sub-topic carries one 24px lift —
 * visibility rows, the default budget fields, then each per-model table.
 * Spacing does the grouping; no extra rule and no extra heading. */
.cc-block{margin-top:24px}
/* A block built from cc-row elements already carries 12px above and below each row,
 * so it needs no lift of its own, and the block under it only the remaining
 * 12px of the 24px rhythm. Keeps every gap in the group at the same 24px. */
.cc-blockRows{margin-top:0}
.cc-blockRows+.cc-block{margin-top:12px}
.cc-list+.cc-blockRows{margin-top:12px}
/* One per-model list: title + count + add on ONE line, then the shared columns.
 * Both tables use the same tracks, so 上下文长度 and 显示名称 line up as a
 * table instead of each table inventing its own widths. */
.cc-list{flex-direction:column;gap:6px;display:flex}
.cc-listHead{align-items:center;gap:8px;min-height:28px;display:flex}
.cc-listTitle{flex:none;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}
.cc-listCount{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.cc-listAdd{flex:none;margin-left:auto}
.cc-listHint{margin:0;padding:0 4px 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cc-listRows{flex-direction:column;gap:6px;display:flex}
.cc-overrideCols{grid-template-columns:minmax(0,1fr) 160px 28px;gap:6px;padding:0 4px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;display:grid}
.cc-listColName{padding-left:6px}
.cc-listColValue{padding-right:8px;text-align:right}
/* The names column holds text, so its header follows the input's own alignment. */
.cc-listColValueStart{padding-right:0;padding-left:8px;text-align:left}
.cc-modelEntry{border:.5px solid var(--dsw-alias-border-l4);border-radius:14px;grid-template-columns:minmax(0,1fr) 160px 28px;align-items:center;gap:6px;padding:4px;display:grid}
.cc-contextSelect{position:relative;min-width:0;display:block}
.cc-fieldInput{box-sizing:border-box;width:100%;height:30px;min-width:0;padding:0 8px;border:.5px solid var(--dsw-alias-border-l4);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;transition:border-color .15s ease}
.cc-fieldInput::placeholder{color:var(--dsw-alias-label-dimmed)}
.cc-fieldInput:focus-visible{border-color:var(--dsw-alias-state-business-primary);outline:none}
.cc-fieldInput:disabled{opacity:.5;cursor:default}
.cc-fieldInputNum{text-align:right;font-variant-numeric:tabular-nums}
/* Value rows (SettingsRowField): the box is as wide as the value it holds. */
.cc-fieldRowInput{width:140px;height:32px;padding:0 10px}
.cc-fieldInputInvalid{border-color:var(--dsw-alias-state-error-primary)}
.cc-contextModel{appearance:none;-webkit-appearance:none;background:var(--dsw-alias-bg-module-platform);font-family:var(--ds-font-family-code);font-size:12px;padding-inline-end:26px;text-overflow:ellipsis;cursor:pointer}
.cc-contextCaret{position:absolute;inset-inline-end:8px;top:50%;color:var(--dsw-alias-label-tertiary);transform:translateY(-50%);pointer-events:none}
.cc-contextError{grid-column:1/-1;padding:2px 6px 2px}
/* Accounts section: entity cards (--dsw-alias-settings-card-*, R20) + concentric R10 inner surface.
 * This ONE body runs full-bleed instead of under the group title's 22px gutter:
 * the gutter lines text up under the title, while these entity cards are
 * surfaces — inset by it they read as a box nested inside the group rather than
 * as content of the page (user report, 2026-11-15). They take the group head's
 * own width, and the body carries a single 8px rhythm — the same gap two cards
 * already use between each other — so the add-account / analytics row is no
 * longer flush against the card above it. Every other group keeps the gutter. */
.cc-accountGroupBody{padding-left:0;gap:8px}
.cc-accountList{flex-direction:column;gap:8px;display:flex}
.cc-accountItem{border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4));border-radius:var(--dsw-radius-xl,20px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));flex-direction:column;gap:10px;padding:12px;display:flex}
.cc-accountItemActive{border-color:var(--dsw-alias-border-l3)}
.cc-accountItemInvalid{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent)}
.cc-accountHead{align-items:center;gap:4px;padding:0 2px;display:flex}
/* One line, never wrapping: the name truncates, the tags keep their size, and
 * the chevron stays pinned to the right edge. */
.cc-accountToggle{flex:1;flex-wrap:nowrap;align-items:center;gap:8px;min-width:0;min-height:32px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;display:flex;overflow:hidden}
.cc-accountToggle:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.cc-dotSpacer{flex:none;width:10px;height:10px;display:inline-block}
.cc-accountName{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.cc-accountTags{flex:0 1 auto;align-items:center;gap:6px;min-width:0;overflow:hidden;display:inline-flex}
.cc-accountTags>*{flex:none}
.cc-unpin{flex:none;color:var(--dsw-alias-label-secondary)}
.cc-iconButton{box-sizing:border-box;flex:none;justify-content:center;align-items:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;transition:transform .15s var(--cc-ease-out),background-color .15s ease,color .15s ease}
.cc-iconButton:active:not(:disabled){transform:scale(.95)}
.cc-iconButton:disabled{cursor:default;opacity:.4}
.cc-iconButton:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
/* Three equal meter columns, each label | track | value: every label starts
 * on the same x, every value ends on the same x, and the tracks share one
 * width — so the row reads as a table, not as three loose fragments. */
/* The meters hang off the account name, not off the card edge: the 18px inset
 * matches the status dot + gap, so the first label lines up under the name. */
.cc-accountMeters{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 20px;padding:0 2px 2px 18px;display:grid}
.cc-miniMeter{grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0;font-size:12px;line-height:18px;display:grid}
.cc-miniMeterLabel{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.cc-miniMeterTrack{overflow:hidden;background:var(--dsw-alias-bg-module-platform);border-radius:999px;height:4px;min-width:0}
.cc-miniMeterFill{display:block;width:100%;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:transform .24s var(--cc-ease-out)}
.cc-miniMeterValue{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
/* The balance has no track: label left, amount right, same two edges. */
.cc-miniMeterPlain{flex-direction:row;justify-content:space-between;align-items:center;gap:8px;min-width:0;font-size:12px;line-height:18px;display:flex}
.cc-accountDetails{container-type:inline-size;flex-direction:column;gap:10px;display:flex}
.cc-accountDetails[hidden]{display:none}
.cc-accountReport{flex-direction:column;gap:10px;display:flex}
.cc-usageHead{align-items:center;gap:8px;display:flex}
.cc-usageTitle{flex:1;margin:0;color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.cc-usageAccount{flex:0 1 auto;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cc-usagePlanStatus{flex:none;margin:0;white-space:nowrap;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.cc-usageHint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
/* Concentric R10 quota surface inside R20 card: holds balance, windows and hairline telemetry strip. */
.cc-usageSurface{border-radius:10px;background:var(--dsw-alias-bg-module-platform);flex-direction:column;gap:12px;padding:12px 14px;display:flex}
.cc-usageHero{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;font-variant-numeric:tabular-nums}
.cc-usageHeroSingle{grid-template-columns:minmax(0,1fr)}
.cc-balance{flex-direction:column;gap:3px;min-width:0;display:flex}
.cc-usageHero:not(.cc-usageHeroSingle) .cc-balance{padding-right:12px;border-right:1px solid var(--dsw-alias-border-l2)}
.cc-usageHeroSpend{flex-direction:column;gap:3px;min-width:0;display:flex}
.cc-usageHeroValueRow{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;min-width:0}
.cc-usageHeroMeta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:17px}
@container (max-width:460px){.cc-usageHero{grid-template-columns:minmax(0,1fr);gap:10px}.cc-usageHero:not(.cc-usageHeroSingle) .cc-balance{padding-right:0;padding-bottom:10px;border-right:0;border-bottom:1px solid var(--dsw-alias-border-l2)}}
.cc-balanceRow{flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:4px 16px;display:flex}
.cc-balanceLabel{color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:17px;font-variant-numeric:tabular-nums}
.cc-balanceValue{color:var(--dsw-alias-label-primary);font-size:20px;font-weight:600;line-height:26px;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.cc-balanceSub{color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:17px;font-variant-numeric:tabular-nums}
.cc-balanceEmpty .cc-balanceValue{color:var(--dsw-alias-state-error-primary)}
.cc-balanceNote{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.cc-usageWindows{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;display:grid}
.cc-usageWindowsSplit{padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2)}
@container (max-width:460px){.cc-usageWindows{grid-template-columns:minmax(0,1fr)}}
.cc-usageWindow{flex-direction:column;gap:5px;display:flex}
.cc-usageWindowHead{align-items:baseline;gap:8px;display:flex}
.cc-usageWindowLabel{flex:1;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cc-usageWindowValue{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:500;line-height:18px;font-variant-numeric:tabular-nums}
.cc-usageExceeded{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.cc-usageBar{overflow:hidden;background:var(--dsw-alias-border-l2);border-radius:999px;height:4px}
.cc-usageBarFill{width:100%;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:transform .24s var(--cc-ease-out)}
.cc-usageBarFillWarn{background:var(--dsw-alias-state-error-primary)}
.cc-usageWindowReset{margin:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.cc-usageStatsHead{align-items:center;justify-content:space-between;gap:8px;display:flex}
.cc-usageSeg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2)}
.cc-usageSegBtn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;font-weight:500;line-height:15px;padding:1px 7px;border-radius:5px;cursor:pointer;white-space:nowrap}
.cc-usageSegBtnActive{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.cc-usageSegBtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.cc-usagePartial{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
/* Text actions under the account cards: one quiet weight, no button chrome. */
.cc-accountActions{flex-wrap:wrap;align-items:center;gap:8px;display:flex}
.cc-panel{border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-module-platform);flex-direction:column;gap:12px;padding:14px 16px;display:flex}
.cc-panelHead{justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;display:flex}
.cc-panelTitle{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.cc-panelInput{width:100%}
.cc-keyField{align-items:center;gap:8px;display:flex}
.cc-panelActions{flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:8px;display:flex}
.cc-inlineForm{flex-direction:column;gap:8px;display:flex}
.cc-inlineActions{align-items:center;gap:8px;display:flex}
/* Notices: quiet module-platform callouts with semantic tinting. */
.cc-notices{flex-direction:column;gap:8px;display:flex}
.cc-notice{box-sizing:border-box;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;display:flex;transition:opacity .18s var(--cc-ease-out),transform .18s var(--cc-ease-out)}
@starting-style{.cc-notice{opacity:0;transform:translateY(-4px)}}
.cc-noticeIcon{flex:none;margin-top:1px;color:var(--dsw-alias-label-tertiary);display:inline-flex}
.cc-noticeBody{flex-direction:column;flex:1;gap:2px;min-width:0;word-break:break-word;display:flex}
.cc-noticeBody>p{margin:0}
.cc-noticeTitle{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}
.cc-noticeActions{flex-wrap:wrap;align-items:center;gap:8px;margin-top:6px;display:flex}
.cc-noticeDetail{color:var(--dsw-alias-label-tertiary)}
.cc-noticeSuccess{background:var(--dsw-alias-state-success-tertiary,color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 10%,transparent))}
.cc-noticeSuccess>.cc-noticeIcon{color:var(--dsw-alias-state-success-primary,#16a34a)}
.cc-noticeWarn{background:var(--dsw-alias-state-warn-tertiary,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent))}
.cc-noticeWarn>.cc-noticeIcon,.cc-noticeWarn .cc-noticeTitle{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#b45309))}
.cc-noticeError{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.cc-noticeError>.cc-noticeIcon,.cc-noticeError .cc-noticeTitle{color:var(--dsw-alias-state-error-primary)}
/* Native SettingsForm-aligned sticky footer bar (replaces custom capsule floating pill). */
.cc-fieldInput,.cc-selector,.cc-switch,.cc-resetLink,.cc-helpButton,.cc-iconButton,.cc-press,.cc-accountToggle{scroll-margin-bottom:64px}
.cc-saveFooter{position:sticky;bottom:-24px;z-index:2;justify-content:space-between;align-items:center;gap:12px;padding:12px 0 8px;border-top:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);display:flex;transition:opacity .18s var(--cc-ease-out),transform .18s var(--cc-ease-out)}
@starting-style{.cc-saveFooter{opacity:0;transform:translateY(6px)}}
.cc-saveStatus{align-items:center;gap:8px;min-width:0;display:inline-flex}
.cc-saveText{min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.cc-saveTextError{color:var(--dsw-alias-state-error-primary);white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
.cc-saveActions{flex:none;align-items:center;gap:8px;display:inline-flex}
.cc-modalActions{justify-content:flex-end;align-items:center;gap:8px;display:flex}
/* Models-page provider card (card.tsx + login-row.tsx) shared classes. */
.cc-providerCard{flex-direction:column;display:flex}
.cc-field{flex-direction:column;gap:6px;padding:12px 0;display:flex}
.cc-fieldHead{align-items:center;gap:8px;display:flex}
.cc-label{flex:1;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:1.5}
.cc-badges{align-items:center;gap:8px;display:inline-flex}
.cc-reset{padding:0;border:none;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.cc-reset:disabled{cursor:default;opacity:.4}
.cc-input{box-sizing:border-box;height:32px;min-width:0;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
.cc-input::placeholder{color:var(--dsw-alias-label-dimmed)}
.cc-input:focus-visible{border-color:var(--dsw-alias-state-business-primary);outline:none}
.cc-input:disabled{opacity:.6;cursor:default}
.cc-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.cc-footer{justify-content:flex-end;align-items:center;gap:8px;padding-top:8px;display:flex}
.cc-footer>.cc-press{flex:none}
.cc-failed{flex:1;min-width:0;margin:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.cc-loginLink{align-items:center;gap:4px;color:var(--dsw-alias-link,var(--dsw-alias-state-business-primary));text-decoration:none;font-size:12px;line-height:18px;display:inline-flex}
.cc-loginDone{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-secondary))}
.cc-loginError{color:var(--dsw-alias-state-error-primary)}
/* Hover rules gated behind fine-pointer media query so taps never leave stuck hover colours.
 * Invalid borders follow plain borders at equal specificity. */
@media (hover:hover) and (pointer:fine){
.cc-fieldInput:hover:not(:disabled),.cc-selector:hover:not(:disabled){border-color:var(--dsw-alias-label-tertiary)}
.cc-fieldInputInvalid:hover:not(:disabled){border-color:var(--dsw-alias-state-error-primary)}
.cc-iconButton:hover:not(:disabled),.cc-helpButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.cc-iconButtonDanger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.cc-dangerButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.cc-resetLink:hover:not(:disabled),.cc-reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.cc-usageSegBtn:hover:not(.cc-usageSegBtnActive){color:var(--dsw-alias-label-primary)}
.cc-disclosure:hover .cc-foldChevron,.cc-accountToggle:hover .cc-foldChevron{color:var(--dsw-alias-label-primary)}
.cc-loginLink:hover{text-decoration:underline;text-underline-position:under}
}
/* Reduced motion neutralises movement and press scale while keeping fades and colours. */
@media (prefers-reduced-motion:reduce){
.cc-foldChevron,.cc-rowControl>.cc-switch>span,.cc-usageBarFill,.cc-miniMeterFill{transition:none}
.cc-press,.cc-iconButton,.cc-helpButton,.cc-resetLink,.cc-selector{transition:background-color .15s ease,color .15s ease,border-color .15s ease}
.cc-rowControl>.cc-switch{transition:background-color .15s ease}
.cc-press:active:not(:disabled),.cc-iconButton:active:not(:disabled),.cc-helpButton:active:not(:disabled),.cc-resetLink:active:not(:disabled),.cc-selector:active:not(:disabled),.cc-switch:active:not(:disabled){transform:none}
.cc-notice,.cc-saveFooter{transition:opacity .18s ease;transform:none}
}
`
