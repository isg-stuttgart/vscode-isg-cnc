; Cycle diagnostics showcase
; Open this file in the extension host to inspect the displayed underlines.

; Valid cycle call: no diagnostic
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=25.5 @P33=4 @P64=1]

; Dynamic variable value: not validated because its runtime value is unknown
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Diameter @P64=0]

; Missing required parameter @P2: the complete cycle call is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P33=4]

; Unknown parameter name @P999: only the parameter name is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=10 @P999=5]

; Negative value below the minimum: only -1 is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=-1]

; Zero is outside the NotZero requirement: only 0 is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=0]

; Value above the maximum and outside the discrete restrictions: only 2 is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=10 @P64=2]

; Integer parameter receives a decimal: only 0.5 is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=10 @P64=0.5]

; Missing value: the parameter name @P2 is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=]

; Quoted string assigned to a numeric parameter: only "10" is underlined
L CYCLE [NAME=SysCalibBacklash1.ecy @P2="10"]

; Missing closing bracket: parameter validation continues and the insertion position is marked
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=-1

; Multiple diagnostics in one call: missing @P4, unknown @P999, and invalid @P7
L CYCLE [NAME=SysMeasWcs1.ecy @P7=10 @P999=5]

; Valid value in the second numeric range [54,59]
L CYCLE [NAME=SysMeasWcs1.ecy @P4=1 @P7=56]

; Valid value in the first numeric range [1,9]
L CYCLE [NAME=SysMeasWcs1.ecy @P4=1 @P7=5]

; Explicitly allowed by ValueRestriction even though it is outside Min/Max and Min2/Max2
L CYCLE [NAME=SysMeasWcs1.ecy @P4=1 @P7=53]

; Missing @P4 plus unknown @P123 plus invalid @P7 plus missing value @P9
L CYCLE [NAME=SysMeasWcs1.ecy \
  @P7=12 \
  @P123=1 \
  @P9= \
]

