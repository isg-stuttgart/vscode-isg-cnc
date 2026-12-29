import { Locale } from "./config";

/** Stable error identifiers produced by arithmetic expression evaluation. */
export enum ArithmeticExpressionErrorCode {
    divisionByZero = "division-by-zero",
    moduloByZero = "modulo-by-zero",
    sqrtDomain = "sqrt-domain",
    lnDomain = "ln-domain",
    logDomain = "log-domain",
    tanDomain = "tan-domain",
    cotDomain = "cot-domain",
    asinDomain = "asin-domain",
    acosDomain = "acos-domain",
    unsignedDomain = "unsigned-domain",
    bitwiseDomain = "bitwise-domain",
    logicalDomain = "logical-domain",
    functionArguments = "function-arguments",
    arrayDimensions = "array-dimensions",
    arrayIndexInteger = "array-index-integer",
    arrayIndex = "array-index",
    arrayDimensionLimit = "array-dimension-limit",
    arrayInitializerLength = "array-initializer-length"
}

interface ErrorMessageContext {
    functionName?: string;
    operator?: string;
    expectedArguments?: number;
    symbolName?: string;
    index?: number;
    expectedDimensions?: number;
    actualDimensions?: number;
    dimension?: number;
    upperBound?: number;
    expectedElements?: number;
    actualElements?: number;
}

type LocalizedErrorMessage = (context: ErrorMessageContext) => string;

const messages: Record<ArithmeticExpressionErrorCode, Record<Locale, LocalizedErrorMessage>> = {
    [ArithmeticExpressionErrorCode.divisionByZero]: {
        [Locale.de]: () => "Division durch null ist nicht zulässig.",
        [Locale.en]: () => "Division by zero is not allowed."
    },
    [ArithmeticExpressionErrorCode.moduloByZero]: {
        [Locale.de]: () => "Modulo durch null ist nicht zulässig.",
        [Locale.en]: () => "Modulo by zero is not allowed."
    },
    [ArithmeticExpressionErrorCode.sqrtDomain]: {
        [Locale.de]: () => "SQRT erfordert ein Argument größer als 0.",
        [Locale.en]: () => "SQRT requires an argument greater than 0."
    },
    [ArithmeticExpressionErrorCode.lnDomain]: {
        [Locale.de]: () => "LN erfordert ein Argument größer als 0.",
        [Locale.en]: () => "LN requires an argument greater than 0."
    },
    [ArithmeticExpressionErrorCode.logDomain]: {
        [Locale.de]: () => "LOG erfordert ein Argument größer als 0.",
        [Locale.en]: () => "LOG requires an argument greater than 0."
    },
    [ArithmeticExpressionErrorCode.tanDomain]: {
        [Locale.de]: () => "TAN ist für diesen Winkel nicht definiert.",
        [Locale.en]: () => "TAN is not defined for this angle."
    },
    [ArithmeticExpressionErrorCode.cotDomain]: {
        [Locale.de]: () => "COT ist für diesen Winkel nicht definiert.",
        [Locale.en]: () => "COT is not defined for this angle."
    },
    [ArithmeticExpressionErrorCode.asinDomain]: {
        [Locale.de]: () => "ASIN erfordert ein Argument zwischen -1 und 1.",
        [Locale.en]: () => "ASIN requires an argument between -1 and 1."
    },
    [ArithmeticExpressionErrorCode.acosDomain]: {
        [Locale.de]: () => "ACOS erfordert ein Argument zwischen -1 und 1.",
        [Locale.en]: () => "ACOS requires an argument between -1 and 1."
    },
    [ArithmeticExpressionErrorCode.unsignedDomain]: {
        [Locale.de]: context => `${context.functionName} erfordert einen Operanden im UNS32-Bereich.`,
        [Locale.en]: context => `${context.functionName} requires an operand in the UNS32 range.`
    },
    [ArithmeticExpressionErrorCode.bitwiseDomain]: {
        [Locale.de]: context =>
            `Bitoperator ${context.operator} erfordert nichtnegative Operanden im UNS32-Bereich.`,
        [Locale.en]: context =>
            `Bit operator ${context.operator} requires non-negative UNS32 operands.`
    },
    [ArithmeticExpressionErrorCode.logicalDomain]: {
        [Locale.de]: context =>
            `Logischer Operator ${context.operator} erfordert nichtnegative Operanden.`,
        [Locale.en]: context =>
            `Logical operator ${context.operator} requires non-negative operands.`
    },
    [ArithmeticExpressionErrorCode.functionArguments]: {
        [Locale.de]: context => `${context.functionName} erwartet ${context.expectedArguments} Argument(e).`,
        [Locale.en]: context =>
            `${context.functionName} expects ${context.expectedArguments} argument${context.expectedArguments === 1 ? "" : "s"}.`
    },
    [ArithmeticExpressionErrorCode.arrayDimensions]: {
        [Locale.de]: context =>
            `${context.symbolName} erwartet ${context.expectedDimensions} Indexdimension(en), erhalten: ${context.actualDimensions}.`,
        [Locale.en]: context =>
            `${context.symbolName} expects ${context.expectedDimensions} index dimension(s), but received ${context.actualDimensions}.`
    },
    [ArithmeticExpressionErrorCode.arrayIndexInteger]: {
        [Locale.de]: context =>
            `Index ${context.index} für Dimension ${context.dimension} von ${context.symbolName} muss eine nichtnegative ganze Zahl sein.`,
        [Locale.en]: context =>
            `Index ${context.index} for dimension ${context.dimension} of ${context.symbolName} must be a non-negative integer.`
    },
    [ArithmeticExpressionErrorCode.arrayIndex]: {
        [Locale.de]: context =>
            `Index ${context.index} für Dimension ${context.dimension} von ${context.symbolName} liegt außerhalb des Bereichs 0..${context.upperBound}.`,
        [Locale.en]: context =>
            `Index ${context.index} for dimension ${context.dimension} of ${context.symbolName} is outside 0..${context.upperBound}.`
    },
    [ArithmeticExpressionErrorCode.arrayDimensionLimit]: {
        [Locale.de]: context =>
            `${context.symbolName} hat ${context.actualDimensions} Dimensionen; unterstützt sind höchstens 4.`,
        [Locale.en]: context =>
            `${context.symbolName} has ${context.actualDimensions} dimensions; at most 4 are supported.`
    },
    [ArithmeticExpressionErrorCode.arrayInitializerLength]: {
        [Locale.de]: context =>
            `${context.symbolName} erwartet ${context.expectedElements} Initialisierungswert(e), erhalten: ${context.actualElements}.`,
        [Locale.en]: context =>
            `${context.symbolName} expects ${context.expectedElements} initializer value(s), but received ${context.actualElements}.`
    }
};

/**
 * Builds a localized message for one arithmetic expression error.
 *
 * @param code Stable error code emitted by the evaluator.
 * @param locale Locale selected in the extension configuration.
 * @param context Optional dynamic values such as function, operator, or arity.
 * @returns The localized diagnostic message.
 */
export function getArithmeticExpressionErrorMessage(
    code: ArithmeticExpressionErrorCode,
    locale: Locale,
    context: ErrorMessageContext = {}
): string {
    return messages[code][locale](context);
}
