package com.karthikdocs.generation;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * app.generation.*: making PDF files from a template and rows of data.
 *
 * @param rendererUrl        the internal PDF renderer (renderer/server.mjs); never public
 * @param maxRecords         documents per run
 * @param maxRequestBytes    the whole request: page HTML of every record, styles, fonts and pictures
 * @param concurrency        PDFs rendered at the same time (match the renderer's CONCURRENCY)
 * @param maxActiveJobsPerUser runs one person may have going at once
 * @param renderTimeout      one PDF
 * @param keepResultsFor     a finished run's file is deleted after this
 * @param workDir            where result files are written while they're kept (default: the temp directory)
 */
@ConfigurationProperties("app.generation")
public record GenerationProperties(
    @DefaultValue("http://localhost:3100") String rendererUrl,
    @DefaultValue("500") int maxRecords,
    @DefaultValue("104857600") long maxRequestBytes,
    @DefaultValue("2") int concurrency,
    @DefaultValue("2") int maxActiveJobsPerUser,
    @DefaultValue("90s") Duration renderTimeout,
    @DefaultValue("30m") Duration keepResultsFor,
    @DefaultValue("") String workDir) {}
