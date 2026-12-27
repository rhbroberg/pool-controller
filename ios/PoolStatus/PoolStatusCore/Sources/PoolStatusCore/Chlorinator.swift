import Foundation

/// `GET /chlorinator`: the pool chlorinator's normal output.
public nonisolated struct ChlorinatorStatus: Decodable, Sendable, Equatable {
    /// Nil until the server has read it from the controller.
    public let setpoint: Int?
    public let minimum: Int
    public let maximum: Int
    public let step: Int
    public let reachesController: Bool
}
