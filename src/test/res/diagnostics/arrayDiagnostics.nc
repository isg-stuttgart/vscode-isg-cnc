; Array/index diagnostics showcase
; Open this file in the extension host to inspect the reported diagnostics.

#VAR
  ; Multidimensional V-array, initialized row-major.
  V.L.Matrix[2][3] : REAL = [1, 1 + 1, SQRT[9], 4, 2 + 3, 6]

  ; P-arrays also have to be declared in #VAR.
  P20[2] = [5 * 2, 20]

  ; Multiline initializer values are parsed across \ continuations.
  V.L.Multiline[2][2] = [1, 2, \
                         3, 4]

  ; Arrays without an initializer receive the documented default value for their type.
  V.L.DefaultNumbers[2]
  V.L.DefaultFlags[2] : BOOLEAN
  V.L.DefaultNames[2] : STRING[20]
#ENDVAR

; Valid constant index and valid computed index: no array diagnostic.
P1 = V.L.Matrix[1][0]
P2 = V.L.Matrix[0][P1 - 3]
P3 = P20[1]

; Array elements participate in ordinary arithmetic evaluation.
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Matrix[1][1] * 5]
SIZEOF[w, f]
; SIZEOF reads one dimension of a declared array. Missing dimensions return -1.
P4 = SIZEOF[V.L.Matrix]
P5 = SIZEOF[V.L.Matrix, 2]
P6 = SIZEOF[V.L.Matrix, 3]
P7 = EXIST[V.L.Matrix[0][0]]
P8 = EXIST[V.L.Matrix[2][0]]
P9 = EXIST[V.E.RuntimeValue]
P10 = V.L.DefaultNumbers[1]
P11 = V.L.DefaultFlags[0]
P12 = V.L.DefaultNames[1]

; Element assignment changes only the selected element.
V.L.Matrix[1][2] = 25
L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Matrix[1][2]]

; Invalid read: first dimension only permits indices 0..1.
P10 = V.L.Matrix[2][0]

; Invalid read: the declaration has two dimensions, but only one index is supplied.
P11 = V.L.Matrix[1]

; Invalid read: array indices have to be non-negative integers.
P12 = V.L.Matrix[1][1.5]
P13 = V.L.Matrix[-1][0]

; Invalid write: second dimension only permits indices 0..2.
V.L.Matrix[0][3] = 9

; Initializer length mismatches
#VAR
  V.L.TooShort[3] = [1, 2]
  V.L.TooLong[2] = [1, 2, 3]
  V.L.MultidimensionalTooShort[2][3] = [1, 2, 3, 4, 5]
#ENDVAR

; More than four dimensions are rejected for documented V-arrays.
#VAR
  V.L.TooMany[1][1][1][1][1] = [1]
#ENDVAR

; A runtime-dependent index remains unknown and must not produce guessed value or bounds diagnostics.
P14 = V.L.Matrix[V.P.Runtime][0]

; Hover examples: place the cursor on a concrete element or its base symbol.
XV.L.Matrix[1][0]
XP20[1]
