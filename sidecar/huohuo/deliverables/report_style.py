"""离线报告的固定样式。CSP 仅允许此样式表的摘要。"""

STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#f3f5f7;color:#172e3a;font:15px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:980px;margin:auto;padding:clamp(16px,4vw,44px)}
header{border-top:4px solid #177765;padding:20px 0}
header b{color:#116656;font-size:14px}
h1,h2,p,figure,dl,dd{margin:0}
h1{font-size:clamp(25px,4vw,38px);line-height:1.28;margin:10px 0;text-wrap:balance}
h2{font-size:22px}
p,dt,small,figcaption,.scale{font-size:14px;font-weight:400;color:#506374}
small{margin-left:6px}
section{margin-bottom:22px;padding:clamp(16px,3.5vw,32px);background:white;border:1px solid #dce3e6;border-radius:12px}
dl{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:24px 0 30px}
dd{font-weight:650;font-size:clamp(17px,3vw,27px);letter-spacing:-.025em}
dl div:first-child dd{color:#116656}
figure{display:grid;grid-template-columns:max-content minmax(170px,1fr);gap:12px}
.chart-scroll{overflow:auto;margin-bottom:16px;padding:10px 2px 2px}
.category{grid-template-columns:auto minmax(min-content,1fr)}
.category figcaption span{flex:1 0 78px;text-align:center;min-width:78px;line-height:1.35}
.category .plot{min-width:0}
.plot{width:100%;height:clamp(180px,30vw,280px);overflow:visible}
line{stroke:#dbe4e7;stroke-width:1}
line.mid,line.minor{stroke-dasharray:3 5}
line.baseline{stroke:#8297a0;stroke-width:1.3}
.s0{--series:#097564}
.s1{--series:#315ca7}
.s2{--series:#af5616}
.s3{--series:#80519e}
.plot rect{fill:var(--series)}
line.zero{stroke:var(--series);stroke-width:3}
polyline.s1{stroke-dasharray:8 4}
polyline.s2{stroke-dasharray:3 4}
polyline.s3{stroke-dasharray:10 4 2 4}
.plot polyline{stroke:var(--series);stroke-width:2.5;fill:none;stroke-linecap:round;stroke-linejoin:round}
.diagram-scroll{overflow:auto}
.diagram-scroll svg{display:block;margin:auto;height:auto}
@media print{.diagram-scroll svg{max-width:100%}}
figcaption,.scale{display:flex;justify-content:space-between;font-size:13px}
.scale{flex-direction:column;text-align:right;line-height:0;white-space:nowrap;min-width:max-content}
figcaption{grid-column:2;fill:currentColor}
.source{display:flex;flex-wrap:wrap;gap:0 16px}
.warning{color:#784410;border-left:3px solid #c17426;padding:4px 12px;background:#fff6e7;margin-top:12px}
.evidence{font-size:12px;margin-top:4px}
details{margin-top:22px;border-top:1px solid #dce3e6}
summary{cursor:pointer;font-weight:650;padding:16px 0}
.scroll{max-height:370px;overflow:auto}
table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:8px 12px;border-bottom:1px solid #e6ebed}
th{position:sticky;top:0;background:#eef4f5;font-weight:600}
th+th,td+td{text-align:right}
.report article{background:white;border:1px solid #dce3e6;border-radius:12px;padding:0 clamp(16px,3.5vw,32px);margin-bottom:22px}
.report section{margin:0;border:0;border-radius:0;padding:24px 0}
.report section+section{border-top:1px solid #dce3e6}
.report h2{font-size:20px;line-height:1.4}
.byline{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:6px 18px;margin-bottom:12px}
.byline small{margin-left:0;font-size:13px}
.evidence-label{color:#116656}
.user_provided-label{color:#854d13}
.model_analysis-label{color:#47578c}
.prose{white-space:pre-wrap;font-size:16px;line-height:1.85;color:#203947}
.report dl{display:flex;flex-wrap:wrap;gap:16px 24px;margin:14px 0 0}
.report dl div{flex:1 1 120px;min-width:0}
.report .scroll{max-height:480px}
.report table{width:100%;white-space:normal}
.report th,.report td{text-align:left;min-width:104px;max-width:380px;vertical-align:top}
.report .numeric{text-align:right}
.report td{white-space:pre-wrap}
.report td.missing{color:#667988}
.legend{display:flex;flex-wrap:wrap;align-items:center;gap:6px 20px;margin:18px 0 12px}
.legend span{display:flex;align-items:center;gap:8px;font-size:14px}
.legend span:before{content:"";width:18px;border-top:4px solid var(--series);flex:none}
.line .legend .s1:before{border-top-style:dashed}
.line .legend .s2:before{border-top-style:dotted}
.legend small{margin-left:auto}
.chart-note{font-size:13px}
.sources{margin-top:18px;padding-top:15px;border-top:1px solid #cad6da}
.sources h2{font-size:16px}
.sources ol{padding-left:22px;margin:8px 0}
.sources li+li{margin-top:12px}
.sources .evidence{font-family:ui-monospace,monospace}
.sources .prose{font-size:14px}
.report details{margin-top:14px}
.report summary{font-size:14px;padding:10px 0;color:#136452}
.report footer{padding:0 2px}
.report footer p{line-height:1.65}
.report :focus-visible{outline:2px solid #097564;outline-offset:3px}
footer p{white-space:pre-wrap;margin-top:6px}
@media(max-width:760px){.minor{display:none}}
@media(max-width:500px){
.mid{display:none}dt,figcaption,.scale{font-size:12px}figure{column-gap:8px}th,td{padding:8px 6px}
.category figcaption span{min-width:50px;flex-basis:50px}
.report section{padding:19px 0}.report h2{font-size:18px}.prose{font-size:15px}
.report dl{gap:12px}.report dl div{flex-basis:90px}
.report .legend small{margin:0}.report .legend{gap:6px 12px}
.report th,.report td{min-width:72px;font-size:13px;padding:8px 4px}
.report .numeric{min-width:49px}
.report tbody .numeric,.report td.date{white-space:nowrap}
.report th{vertical-align:bottom;text-wrap:balance}
.report .column-unit{display:block;font-size:12px;font-weight:400}
}
@media print{body{background:white}main,section,.report article{padding:0}.report article{border:0}section{border:0}figure,dl,tr,.legend{break-inside:avoid}.scroll{max-height:none;overflow:visible}th{position:static}}
"""
