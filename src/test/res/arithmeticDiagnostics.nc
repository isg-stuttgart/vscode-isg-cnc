; Arithmetic expression and assignment tracking showcase

; Known declaration value and sequential overwrite
#VAR
  V.L.Diameter : REAL = 10
  V.L.Axis : UNS32 = 1
  V.L.BranchValue = 5
#ENDVAR
V.L.Diameter = V.L.Diameter + V.L.Diameter
V.L.Diameter = 20
P2 = 54
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Diameter]       ; current value: 20

V.L.Diameter = V.L.Axis + 24
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Diameter]       ; current value: 25

; P-parameters are tracked without a declaration block
N10 P10 = 20
N20 P11 = P10 * 2
N30 P12 = [P11 + 5] / 3
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P12]               ; current value: 15

; Definite cycle range error after expression evaluation
N40 P13 = P10 - 30
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P13]               ; error: -10

; One invalid conditional path creates a warning
$IF V.L.Axis == 1
  V.L.BranchValue = 0
$ENDIF
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.BranchValue]    ; possible values: 5 or 0

; Multiple conditional assignments create several possible values
$IF V.L.Axis == 1
  V.L.BranchValue = 8
$ELSE
  V.L.BranchValue = 0
$ENDIF
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.BranchValue]    ; possible values: 5, 8, or 0

; A later unconditional assignment makes the value certain again
V.L.BranchValue = 12
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.BranchValue]    ; current value: 12

; Operator precedence and square-bracket grouping
P20 = 1 + 2 * 3
P21 = [1 + 2] * 3
P22 = 2 ** 3 ** 2
P23 = 11 MOD 3

; Safe arithmetic functions
P24 = ABS[-5]
P25 = SQR[4]
P26 = SQRT[9]
P27 = EXP[2]
P28 = DEXP[2]
P29 = INT[12.9]
P30 = FRACT[12.9]
P31 = ROUND[77.5]
P32 = CEIL[8.3]
P33 = FLOOR[8.7]
P34 = MIN[3, 8]
P35 = MAX[3, 8]
P36 = SIGN[-2]
P37 = SIN[90]
P38 = COS[0]
P39 = ATAN2[100, 100]

; Long nested expression; expected value: 31.25
; Calculation: [2 + 3] * 4 = 20
;              SQRT[SQR[3] + SQR[4]] = 5
;              20 + 5 + SIN[30] * 10 = 30
;              MAX[MIN[7, 8], 6] = 7
;              [30 + ABS[-3] - 7 / 4] = 31.25
P60 = [ [2 + 3] * 4 ] + SQRT[SQR[3] + SQR[4]] + SIN[30] * 10 + ABS[-3] - MAX[MIN[7, 8], 6] / 4
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P60]               ; evaluated assigned value: 31.25

; Domain errors outside cycle calls
P40 = SQRT[0]
P41 = LN[0]
P42 = LOG[-1]
P43 = ASIN[2]
P44 = ACOS[-2]
P45 = TAN[90]
P46 = COT[0]
P47 = 10 / 0
P48 = 10 MOD 0

; Bitwise and logical operators
P50 = 1 & 3
P51 = 1 | 2
P52 = 1 ^ 3
P53 = INV[0]
P54 = TRUE AND FALSE
P55 = TRUE XOR FALSE
P56 = FALSE || TRUE
P57 = NOT[0.49]

; Invalid operands for bitwise and logical operators
P58 = -1 & 3
P59 = -1 AND TRUE

; Unknown runtime values remain unevaluated
V.L.RuntimeValue = V.P.EXTERNAL
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.RuntimeValue]

; Hover examples: place the cursor on the variable names below
XV.L.Diameter
XV.L.BranchValue
XP10
